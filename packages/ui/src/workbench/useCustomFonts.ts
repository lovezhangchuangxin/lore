import { getWorkbenchRuntime } from "../runtime";

export function useCustomFonts() {
  return getWorkbenchRuntime().customFonts;
}
