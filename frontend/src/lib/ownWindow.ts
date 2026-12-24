/** The map opened in a window of its own has no menu. Read once: the address changes while the map is used. */
export const OWN_WINDOW = new URLSearchParams(globalThis.location?.search ?? "").get("window") === "1";
