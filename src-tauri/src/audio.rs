use rustfft::{num_complex::Complex, FftPlanner};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub static AUDIO_CAPTURE_ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn set_audio_capture_active(active: bool) {
    AUDIO_CAPTURE_ACTIVE.store(active, Ordering::Relaxed);
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioBeatPayload {
    pub energy: f32,
    pub bass: f32,
    pub mid: f32,
    pub high: f32,
    pub pulse: f32,
}

#[cfg(target_os = "windows")]
mod win_wasapi {
    use super::*;
    use std::ptr;
    use windows::core::{implement, GUID, PCWSTR};
    use windows::Win32::Foundation::{HANDLE, PROPERTYKEY};
    use windows::Win32::Media::Audio::{
        eConsole, eRender, EDataFlow, ERole, IAudioCaptureClient, IAudioClient,
        IMMDeviceEnumerator, IMMNotificationClient, IMMNotificationClient_Impl, MMDeviceEnumerator,
        AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_E_DEVICE_IN_USE, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_LOOPBACK, DEVICE_STATE, WAVEFORMATEXTENSIBLE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Threading::{
        AvRevertMmThreadCharacteristics, AvSetMmThreadCharacteristicsW,
    };

    const WAVE_FORMAT_PCM_TAG: u16 = 1;
    const WAVE_FORMAT_IEEE_FLOAT_TAG: u16 = 3;
    const WAVE_FORMAT_EXTENSIBLE_TAG: u16 = 0xFFFE;
    const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: GUID =
        GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);
    const FFT_SIZE: usize = 2048;

    #[implement(IMMNotificationClient)]
    struct DeviceChangeNotifier {
        flag: Arc<AtomicBool>,
    }

    impl IMMNotificationClient_Impl for DeviceChangeNotifier_Impl {
        fn OnDeviceStateChanged(&self, _pwstrdeviceid: &PCWSTR, _dwnewstate: DEVICE_STATE) -> windows::core::Result<()> {
            Ok(())
        }
        fn OnDeviceAdded(&self, _pwstrdeviceid: &PCWSTR) -> windows::core::Result<()> {
            Ok(())
        }
        fn OnDeviceRemoved(&self, _pwstrdeviceid: &PCWSTR) -> windows::core::Result<()> {
            Ok(())
        }
        fn OnDefaultDeviceChanged(
            &self,
            flow: EDataFlow,
            role: ERole,
            _pwstrdefaultdeviceid: &PCWSTR,
        ) -> windows::core::Result<()> {
            if flow == eRender && role == eConsole {
                self.flag.store(true, Ordering::Relaxed);
            }
            Ok(())
        }
        fn OnPropertyValueChanged(&self, _pwstrdeviceid: &PCWSTR, _key: &PROPERTYKEY) -> windows::core::Result<()> {
            Ok(())
        }
    }

    struct ComGuard;
    impl Drop for ComGuard {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    struct CoTaskMemGuard(*mut std::ffi::c_void);
    impl Drop for CoTaskMemGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CoTaskMemFree(Some(self.0)) };
            }
        }
    }

    struct MmcssGuard(Option<HANDLE>);
    impl Drop for MmcssGuard {
        fn drop(&mut self) {
            if let Some(h) = self.0 {
                unsafe {
                    let _ = AvRevertMmThreadCharacteristics(h);
                }
            }
        }
    }

    fn emit_beat(app: &AppHandle, payload: &AudioBeatPayload) {
        for (label, win) in app.webview_windows() {
            if label.starts_with("overlay-")
                || (label == "player" && win.is_visible().unwrap_or(false))
            {
                let _ = app.emit_to(&label, "audio-beat", payload);
            }
        }
    }

    pub fn run_loopback(app: AppHandle) {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        let _com_guard = ComGuard;

        // Register MMCSS "Pro Audio" so Windows doesn't coalesce 16ms sleeps
        let _mmcss_guard = unsafe {
            let task_name: Vec<u16> = "Pro Audio\0".encode_utf16().collect();
            let mut task_idx = 0u32;
            let handle = AvSetMmThreadCharacteristicsW(PCWSTR(task_name.as_ptr()), &mut task_idx).ok();
            MmcssGuard(handle)
        };

        let device_changed = Arc::new(AtomicBool::new(false));
        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_SIZE);

        let hann: Vec<f32> = (0..FFT_SIZE)
            .map(|i| {
                0.5 * (1.0 - (2.0 * std::f32::consts::PI * i as f32 / (FFT_SIZE - 1) as f32).cos())
            })
            .collect();

        let enumerator_opt: Option<IMMDeviceEnumerator> =
            unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok() };
        let _notifier_token: Option<IMMNotificationClient> = enumerator_opt.as_ref().and_then(|en| {
            let client: IMMNotificationClient = DeviceChangeNotifier {
                flag: device_changed.clone(),
            }
            .into();
            unsafe { en.RegisterEndpointNotificationCallback(&client).ok()? };
            Some(client)
        });

        // Dual-timescale dBFS AGC state
        let mut agc_loudness_db = -24.0_f32;
        let mut smooth_pulse = 0.0_f32;
        let mut prev_bass = 0.0_f32;
        let mut last_emitted_pulse = -1.0_f32;

        loop {
            if !AUDIO_CAPTURE_ACTIVE.load(Ordering::Relaxed) {
                smooth_pulse = 0.0;
                last_emitted_pulse = -1.0;
                std::thread::sleep(Duration::from_millis(150));
                continue;
            }

            device_changed.store(false, Ordering::Relaxed);
            match capture_session(
                &app,
                &device_changed,
                &*fft,
                &hann,
                &mut agc_loudness_db,
                &mut smooth_pulse,
                &mut prev_bass,
                &mut last_emitted_pulse,
            ) {
                Ok(()) => {}
                Err(e) if e.code() == AUDCLNT_E_DEVICE_IN_USE => {
                    std::thread::sleep(Duration::from_millis(1000));
                }
                Err(_) => {
                    std::thread::sleep(Duration::from_millis(500));
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn capture_session(
        app: &AppHandle,
        device_changed: &AtomicBool,
        fft: &dyn rustfft::Fft<f32>,
        hann: &[f32],
        agc_loudness_db: &mut f32,
        smooth_pulse: &mut f32,
        prev_bass: &mut f32,
        last_emitted_pulse: &mut f32,
    ) -> windows::core::Result<()> {
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole)?;
            let audio_client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;

            let fmt_ptr = audio_client.GetMixFormat()?;
            let _fmt_guard = CoTaskMemGuard(fmt_ptr as *mut _);
            let fmt = &*fmt_ptr;
            let channels = fmt.nChannels.max(1) as usize;
            let sample_rate = fmt.nSamplesPerSec.max(8000) as f32;
            let bits = fmt.wBitsPerSample;
            let tag = fmt.wFormatTag;

            let is_float = if tag == WAVE_FORMAT_IEEE_FLOAT_TAG {
                true
            } else if tag == WAVE_FORMAT_EXTENSIBLE_TAG {
                let ext = &*(fmt_ptr as *const WAVEFORMATEXTENSIBLE);
                let subformat = std::ptr::addr_of!(ext.SubFormat).read_unaligned();
                subformat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
            } else {
                tag != WAVE_FORMAT_PCM_TAG && bits == 32
            };

            let hns_buffer: i64 = 500_000;
            audio_client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK,
                hns_buffer,
                0,
                fmt_ptr,
                None,
            )?;

            let capture_client: IAudioCaptureClient = audio_client.GetService()?;
            audio_client.Start()?;

            let mut ring = vec![0.0_f32; FFT_SIZE];
            let mut ring_pos = 0usize;
            let mut fft_buf = vec![Complex::new(0.0_f32, 0.0_f32); FFT_SIZE];

            let bin_hz = sample_rate / FFT_SIZE as f32;
            let bass_start = ((24.0 / bin_hz).floor() as usize).max(1);
            let bass_end = ((150.0 / bin_hz).ceil() as usize).clamp(bass_start + 1, FFT_SIZE / 2);
            let mid_end = ((2000.0 / bin_hz).ceil() as usize).clamp(bass_end + 1, FFT_SIZE / 2);
            let high_end = ((8000.0 / bin_hz).ceil() as usize).clamp(mid_end + 1, FFT_SIZE / 2);

            let dt = 0.016_f32;
            let attack_alpha = 1.0 - (-dt / 0.050).exp(); // 50ms fast attack
            let release_alpha = 1.0 - (-dt / 2.800).exp(); // 2.8s slow release

            loop {
                if !AUDIO_CAPTURE_ACTIVE.load(Ordering::Relaxed) || device_changed.load(Ordering::Relaxed) {
                    let _ = audio_client.Stop();
                    return Ok(());
                }

                let mut packet_frames = capture_client.GetNextPacketSize()?;
                let mut sum_sq = 0.0_f32;
                let mut total_samples = 0usize;

                while packet_frames > 0 {
                    let mut data_ptr: *mut u8 = ptr::null_mut();
                    let mut num_frames: u32 = 0;
                    let mut flags: u32 = 0;

                    capture_client.GetBuffer(
                        &mut data_ptr,
                        &mut num_frames,
                        &mut flags,
                        None,
                        None,
                    )?;

                    let frames = num_frames as usize;
                    if (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) == 0
                        && !data_ptr.is_null()
                        && frames > 0
                    {
                        if is_float && bits == 32 {
                            let slice = std::slice::from_raw_parts(
                                data_ptr as *const f32,
                                frames * channels,
                            );
                            for frame in slice.chunks_exact(channels) {
                                let mono = frame.iter().copied().sum::<f32>() / channels as f32;
                                ring[ring_pos] = mono;
                                ring_pos = (ring_pos + 1) % FFT_SIZE;
                                sum_sq += mono * mono;
                                total_samples += 1;
                            }
                        } else if bits == 16 {
                            let slice = std::slice::from_raw_parts(
                                data_ptr as *const i16,
                                frames * channels,
                            );
                            for frame in slice.chunks_exact(channels) {
                                let mono = frame.iter().map(|&s| s as f32 / 32768.0).sum::<f32>()
                                    / channels as f32;
                                ring[ring_pos] = mono;
                                ring_pos = (ring_pos + 1) % FFT_SIZE;
                                sum_sq += mono * mono;
                                total_samples += 1;
                            }
                        } else if bits == 24 {
                            let stride = channels * 3;
                            let slice = std::slice::from_raw_parts(data_ptr, frames * stride);
                            for frame in slice.chunks_exact(stride) {
                                let mut acc = 0.0_f32;
                                for ch in 0..channels {
                                    let b = &frame[ch * 3..ch * 3 + 3];
                                    let raw = ((b[0] as i32) << 8)
                                        | ((b[1] as i32) << 16)
                                        | ((b[2] as i32) << 24);
                                    acc += (raw >> 8) as f32 / 8_388_608.0;
                                }
                                let mono = acc / channels as f32;
                                ring[ring_pos] = mono;
                                ring_pos = (ring_pos + 1) % FFT_SIZE;
                                sum_sq += mono * mono;
                                total_samples += 1;
                            }
                        } else if !is_float && bits == 32 {
                            let slice = std::slice::from_raw_parts(
                                data_ptr as *const i32,
                                frames * channels,
                            );
                            for frame in slice.chunks_exact(channels) {
                                let mono = frame
                                    .iter()
                                    .map(|&s| s as f32 / 2_147_483_648.0)
                                    .sum::<f32>()
                                    / channels as f32;
                                ring[ring_pos] = mono;
                                ring_pos = (ring_pos + 1) % FFT_SIZE;
                                sum_sq += mono * mono;
                                total_samples += 1;
                            }
                        }
                    }

                    capture_client.ReleaseBuffer(num_frames)?;
                    packet_frames = capture_client.GetNextPacketSize()?;
                }

                if total_samples > 0 {
                    let rms = (sum_sq / total_samples as f32).sqrt();
                    let rms_db = 20.0 * (rms + 1e-6).log10();

                    // -65 dBFS noise gate
                    if rms_db < -65.0 {
                        *smooth_pulse *= 0.84;
                        if *smooth_pulse < 0.01 {
                            *smooth_pulse = 0.0;
                        }
                        if (*smooth_pulse - *last_emitted_pulse).abs() > 0.012 {
                            *last_emitted_pulse = *smooth_pulse;
                            emit_beat(
                                app,
                                &AudioBeatPayload {
                                    energy: 0.0,
                                    bass: 0.0,
                                    mid: 0.0,
                                    high: 0.0,
                                    pulse: *smooth_pulse,
                                },
                            );
                        }
                    } else {
                        for i in 0..FFT_SIZE {
                            let sample = ring[(ring_pos + i) % FFT_SIZE];
                            fft_buf[i] = Complex::new(sample * hann[i], 0.0);
                        }
                        fft.process(&mut fft_buf);

                        let norm_scale = 1.0 / (FFT_SIZE as f32 * FFT_SIZE as f32);
                        let mut bass_pwr = 0.0_f32;
                        let mut mid_pwr = 0.0_f32;
                        let mut high_pwr = 0.0_f32;

                        for i in bass_start..bass_end {
                            bass_pwr += fft_buf[i].norm_sqr() * norm_scale;
                        }
                        for i in bass_end..mid_end {
                            mid_pwr += fft_buf[i].norm_sqr() * norm_scale;
                        }
                        for i in mid_end..high_end {
                            high_pwr += fft_buf[i].norm_sqr() * norm_scale;
                        }

                        let bass_db = 10.0 * (bass_pwr + 1e-10).log10();
                        let mid_db = 10.0 * (mid_pwr + 1e-10).log10();
                        let high_db = 10.0 * (high_pwr + 1e-10).log10();

                        // Dual-timescale dBFS AGC
                        let agc_alpha = if rms_db > *agc_loudness_db {
                            attack_alpha
                        } else {
                            release_alpha
                        };
                        *agc_loudness_db += (rms_db - *agc_loudness_db) * agc_alpha;
                        let ref_db = (*agc_loudness_db).clamp(-50.0, -4.0);

                        // Soft-knee tanh compression relative to program loudness
                        let norm_bass = ((bass_db - (ref_db - 6.0)) / 18.0).max(0.0).tanh();
                        let norm_mid = ((mid_db - (ref_db - 8.0)) / 18.0).max(0.0).tanh();
                        let norm_high = ((high_db - (ref_db - 14.0)) / 20.0).max(0.0).tanh();

                        let onset = (norm_bass - *prev_bass).max(0.0);
                        *prev_bass = norm_bass * 0.6 + *prev_bass * 0.4;

                        let target_pulse =
                            (norm_bass * 0.62 + onset * 1.15 + norm_high * 0.15).clamp(0.0, 1.0);
                        if target_pulse > *smooth_pulse {
                            *smooth_pulse = *smooth_pulse * 0.30 + target_pulse * 0.70;
                        } else {
                            *smooth_pulse *= 0.84;
                        }

                        if (*smooth_pulse - *last_emitted_pulse).abs() > 0.012 {
                            *last_emitted_pulse = *smooth_pulse;
                            emit_beat(
                                app,
                                &AudioBeatPayload {
                                    energy: ((rms_db - (ref_db - 12.0)) / 20.0).clamp(0.0, 1.0),
                                    bass: norm_bass,
                                    mid: norm_mid,
                                    high: norm_high,
                                    pulse: *smooth_pulse,
                                },
                            );
                        }
                    }
                } else {
                    *smooth_pulse *= 0.84;
                    if *smooth_pulse < 0.01 {
                        *smooth_pulse = 0.0;
                    }
                    if (*smooth_pulse - *last_emitted_pulse).abs() > 0.012 {
                        *last_emitted_pulse = *smooth_pulse;
                        emit_beat(
                            app,
                            &AudioBeatPayload {
                                energy: 0.0,
                                bass: 0.0,
                                mid: 0.0,
                                high: 0.0,
                                pulse: *smooth_pulse,
                            },
                        );
                    }
                }

                std::thread::sleep(Duration::from_millis(16));
            }
        }
    }
}

pub fn start_audio_watcher(app: AppHandle) {
    #[cfg(target_os = "windows")]
    std::thread::spawn(move || {
        win_wasapi::run_loopback(app);
    });
}
