import { useRouteError } from "react-router-dom";
import { errorMessage } from "@/lib/format";

/** Shown instead of a screen that crashed. Nothing in the case is lost: every change is stored when it is made. */
export function ScreenError() {
  const error = useRouteError();
  return (
    <div className="grid min-h-full place-items-center p-10 text-center" role="alert">
      <div className="max-w-lg">
        <h1 className="title text-[32px]">This screen stopped working</h1>
        <p className="mt-2 text-sm text-muted">Your case is safe on disk. Load the screen again, or open another one from the menu.</p>
        <pre className="mt-4 overflow-auto rounded border border-line bg-well p-3 text-left text-xs whitespace-pre-wrap text-muted">{errorMessage(error)}</pre>
        <button className="btn btn-primary mt-5" onClick={() => window.location.reload()}>Load again</button>
      </div>
    </div>
  );
}
