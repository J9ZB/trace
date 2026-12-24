"""HTML → PDF through the local Chromium that Playwright installed. Scripts are off and nothing is fetched."""

from __future__ import annotations


class PdfError(RuntimeError):
    pass


def html_to_pdf(html: str) -> bytes:
    from playwright.sync_api import Error as PlaywrightError
    from playwright.sync_api import sync_playwright

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            try:
                page = browser.new_context(java_script_enabled=False, offline=True).new_page()
                page.set_content(html, wait_until="load")
                return page.pdf(format="A4", print_background=True, display_header_footer=True,
                                header_template="<span></span>",
                                footer_template="<div style='font-size:8px;width:100%;text-align:center;color:#666'>"
                                                "<span class='pageNumber'></span> / <span "
                                                "class='totalPages'></span></div>",
                                margin={"top": "16mm", "bottom": "18mm", "left": "15mm", "right": "15mm"})
            finally:
                browser.close()
    except PlaywrightError as exc:
        if "Executable doesn't exist" in str(exc):
            raise PdfError("Making a PDF needs Chromium for Playwright. Install it with: "
                           ".venv\\Scripts\\python -m playwright install chromium") from exc
        raise PdfError(f"The PDF could not be made: {str(exc).splitlines()[0]}") from exc
