import { useEffect } from "react";
import { OverlayView } from "./components/OverlayView";
import { PlayerView } from "./components/PlayerView";
import { SettingsView } from "./components/SettingsView";
import "./App.css";

function App() {
  const view = new URLSearchParams(window.location.search).get("view") ?? "settings";

  useEffect(() => {
    document.documentElement.dataset.view = view;
  }, [view]);

  if (view === "overlay") return <OverlayView />;
  if (view === "player") return <PlayerView />;
  return <SettingsView />;
}

export default App;
