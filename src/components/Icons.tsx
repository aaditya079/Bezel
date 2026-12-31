import React from "react";

interface IconProps {
  size?: number;
  className?: string;
}

const baseProps = (size: number, className?: string): React.SVGProps<SVGSVGElement> => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  className,
  "aria-hidden": true,
});

export function IconPrev({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M19 19L9 12l10-7v14z" />
      <path d="M5 5v14" />
    </svg>
  );
}

export function IconNext({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M5 5l10 7-10 7V5z" />
      <path d="M19 5v14" />
    </svg>
  );
}

export function IconPlay({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M7 5l12 7-12 7V5z" />
    </svg>
  );
}

export function IconPause({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M8 5v14" />
      <path d="M16 5v14" />
    </svg>
  );
}

export function IconPlus({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  );
}

export function IconMinus({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M5 12h14" />
    </svg>
  );
}

export function IconClose({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M6 6l12 12" />
      <path d="M18 6L6 18" />
    </svg>
  );
}

export function IconMinimize({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M5 12h14" />
    </svg>
  );
}

export function IconMore({ size = 14, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </svg>
  );
}

export function IconSparkles({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12 3l1.8 4.9L18.7 9.7l-4.9 1.8L12 16.4l-1.8-4.9-4.9-1.8 4.9-1.8L12 3z" />
    </svg>
  );
}

export function IconArt({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <circle cx="9" cy="9" r="1.5" />
      <path d="M20 15l-4.5-4.5L7 19" />
    </svg>
  );
}

export function IconFullscreen({ size = 13, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M8 3H5a2 2 0 0 0-2 2v3" />
      <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
      <path d="M3 16v3a2 2 0 0 0 2 2h3" />
      <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}
