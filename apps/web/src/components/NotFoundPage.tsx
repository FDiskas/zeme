import { Link } from "react-router-dom";
import { NOT_FOUND_PAGE } from "@zeme/shared";
import { useDocumentTitle } from "../lib/useDocumentTitle";

// Any address the app has no page for; nginx answers it with status 404.
export function NotFoundPage() {
  useDocumentTitle(NOT_FOUND_PAGE.title);
  return (
    <main id="main" className="container grid justify-items-start gap-6 pt-16 pb-24 md:pt-24">
      <h1 className="text-display">Puslapis nerastas</h1>
      <p className="max-w-[60ch] text-lg text-ink-2">
        Tokio puslapio nėra. Galbūt nuoroda pasenusi arba adrese yra klaida.
      </p>
      <Link to="/" className="btn btn--s">
        Į pradžią
      </Link>
    </main>
  );
}
