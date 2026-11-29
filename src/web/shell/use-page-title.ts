import { useEffect } from "react";
import { pageTitle } from "./page-title";

export function usePageTitle(status: string | null, name: string | null): void {
  useEffect(() => {
    if (status === null || name === null || name === "") {
      return;
    }
    const previousTitle = document.title;
    document.title = pageTitle(status, name);
    return () => {
      document.title = previousTitle;
    };
  }, [status, name]);
}
