import { createContext, useContext } from "react";

export const ActiveModuleContext = createContext<string>("hub");

export function useActiveModuleId(): string {
  return useContext(ActiveModuleContext);
}
