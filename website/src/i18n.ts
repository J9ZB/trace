/** The website is in English only; the country finder shares its code with the program, which asks for these. */
export const rtl = false;
export const isolate = (text: string) => text;
export const tr = (key: string, ...args: unknown[]) => key.replace(/\{(\d)\}/g, (_, i) => String(args[Number(i)]));
