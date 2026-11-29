import { useEffect } from "react";

// The browser tab's title, the same words the server put in the page's head
// (packages/shared/src/seo.ts), so a search engine that runs the app sees
// what it read in the HTML. Without a title the tab keeps the one it has.
export function useDocumentTitle(title: string | undefined): void {
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);
}
