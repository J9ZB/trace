/** What the server says, in Arabic. The server writes its reports with the same file, so a sentence is translated once. */
import book from "../../../backend/app/core/arabic.json";

export const SERVER: Record<string, string> = book.texts;
/** Names of one word that are only the server's in some places, such as "Crop". */
export const OWN: Record<string, string> = book.own;
/** How a place was found, as the server stores it. */
export const WAYS: Record<string, string> = book.ways;
