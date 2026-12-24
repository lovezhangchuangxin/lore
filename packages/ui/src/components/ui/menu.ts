import type { IconName } from "../../icons";

export interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconName;
  readonly danger?: boolean;
  readonly disabled?: boolean;
}

export interface MenuAction extends MenuItem {
  readonly onSelect: () => void;
}
