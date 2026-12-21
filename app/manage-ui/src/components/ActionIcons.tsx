// Shared line icons. The owning button supplies the accessible name and state color.
type IconProps = {
  size?: number;
  className?: string;
};

function actionIcon(d: string, viewBox = "0 0 24 24") {
  // biome-ignore lint/correctness/noComponentHookFactories: preserve baseline icon factory component
  // biome-ignore lint/correctness/noComponentHookFactories: preserve baseline icon factory component
  return function ActionIcon({ size = 16, ...props }: IconProps) {
    const stroke = size <= 14 ? 1 : size >= 24 ? 1.5 : 1.2;
    return (
      <svg
        {...props}
        data-action-icon=""
        width={size}
        height={size}
        viewBox={viewBox}
        fill="none"
        stroke="currentColor"
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d={d} vectorEffect="non-scaling-stroke" />
      </svg>
    );
  };
}

export const IconPlus = actionIcon("M12 4v16M4 12h16");
export const IconMinus = actionIcon("M5 12h14");
export const IconClose = actionIcon("M6 6l12 12M18 6 6 18");
export const IconCheck = actionIcon("m3.5 8.5 3 3 6-7", "0 0 16 16");
export const IconChevronLeft = actionIcon("M15 6l-6 6 6 6");
export const IconChevronUp = actionIcon("M6 15l6-6 6 6");
export const IconChevronRight = actionIcon("M9 6l6 6-6 6");
export const IconChevronDown = actionIcon("M6 9l6 6 6-6");
export const IconRefresh = actionIcon("M20 11A8 8 0 106.3 16.7M20 4v7h-7");
export const IconPencil = actionIcon("M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4");
export const IconPin = actionIcon("M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6zM12 16v5");
export const IconTrash = actionIcon(
  "M4 7h16M9 7V5a1 1 0 011-1h4a1 1 0 011 1v2M6 7l1 13a1 1 0 001 1h8a1 1 0 001-1l1-13",
);
export const IconCopy = actionIcon(
  "M11 9h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM5 15V5a2 2 0 012-2h8",
);
export const IconSearch = actionIcon(
  "M7 12a5 5 0 1 1 0-10 5 5 0 1 1 0 10ZM10.667 11.1133L14.0537 14.5",
  "0 0 16 16",
);
// Figma 6377:473 send-diagonal
export const IconSend = actionIcon(
  "M22.1525 3.55273L11.1772 21.0039L9.50684 12.4073L2 7.89747L22.1525 3.55273ZM9.45508 12.4431L22.1519 3.55273",
);
