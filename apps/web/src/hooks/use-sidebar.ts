import { createContext, useContext, type Dispatch, type SetStateAction } from "react";

export interface SidebarContextValue {
  open: boolean;
  overlay: boolean;
  setTotalPanelWidth?: Dispatch<SetStateAction<number>>;
  setOpen: (open: boolean) => void;
  toggle: () => void;
}

export const SidebarContext = createContext<SidebarContextValue | undefined>(
  undefined
);

export function useSidebar() {
  const ctx = useContext(SidebarContext);
  if (!ctx) {
    throw new Error("useSidebar must be used within SidebarProvider");
  }
  return ctx;
}
