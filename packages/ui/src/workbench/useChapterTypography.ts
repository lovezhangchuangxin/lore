import { getWorkbenchRuntime } from "../runtime";

export function useChapterTypography() {
  return getWorkbenchRuntime().typography;
}
