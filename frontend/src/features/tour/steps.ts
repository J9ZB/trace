import { tr } from "@/lib/i18n";

export interface Step {
  /** the screen this step is about */
  path: string;
  /** the part of it that is lit; without one, or when it is not there, the whole screen */
  at?: string;
  title: string;
  text: string;
}

const link = (path: string) => `nav a[href="${path}"]`;

export const STEPS: Step[] = [
  { path: "/cases", at: "[data-testid=current-case]", title: tr("Start with a file or a place"), text: tr("Drop a photo, video, sound or document on any screen, or paste a screenshot with Ctrl+V. In this box you can type a link, coordinates or the name of a place. Files stay on your PC.") },
  { path: "/cases", at: "[data-testid=questions]", title: tr("Or start with a tool"), text: tr("The tools on this side ask for a file and open it straight away: reverse image search, the viewer, a 3D model from one photo, sound. The ones next to them start with a place or a time.") },
  { path: "/library", at: "main [role=group][aria-label]", title: tr("All your files are in the Library"), text: tr("Double-click a photo or video to open the viewer. There you can zoom, sharpen, check for editing, search the web for it or make a 3D model. Tick several files to pin, compare or scan them together.") },
  { path: "/analysis", title: tr("What a file says about itself"), text: tr("Metadata shows camera, date and location of all files in one table, and finds copies of the same picture. Files with a location can be opened on the map or saved for Google Earth.") },
  { path: "/texts", title: tr("Search the words in your pictures"), text: tr("Trace reads signs, screenshots and video frames. Search them like a document. Phone numbers, web addresses and names it finds are listed at the side. Objects, the next screen in the menu, does the same for cars, people and other things.") },
  { path: "/audio", title: tr("Look at a sound"), text: tr("See a recording as a picture, remove noise, slow it down and find cuts. The hum of the mains can tell in which part of the world it was made.") },
  { path: "/where", at: "[data-testid=where-panel]", title: tr("Which country is it?"), text: tr("Add what you see or hear: languages, money, road signs, plugs, the side of the road. Every country gets a percentage, and Trace says what to look for next. Here you can also search for things that stand near each other.") },
  { path: "/landmark", title: tr("Look at it from above"), text: tr("Satellite and street maps with pins, distances and areas. Keep your photo open next to the map and save everything for Google Earth.") },
  { path: "/terrain", title: tr("Compare the hills"), text: tr("Trace draws the mountains as they look from any place. Trace the skyline in your photo, and it tells you which view fits best.") },
  { path: "/sun", at: "[data-testid=sun-panel]", title: tr("Read a shadow"), text: tr("From a shadow you can find the time of day, the date or the places where it is possible. Mark the shadow in your photo or type its length.") },
  { path: "/board", title: tr("Put it together"), text: tr("Place photos, posts, maps and notes on the board and connect them. The Timeline shows the same things in order of time. From Pinned you can make a report.") },
  { path: "/browser", title: tr("Collect from the web"), text: tr("Open pages in Trace, highlight words and save the page with its date and address, so that you still have it when it is gone.") },
  { path: "/lookup", at: link("/lookup"), title: tr("Ask about a name or number"), text: tr("Type an email address, username, website, phone number, plane or ship. You see who is asked before anything is sent. Under Websites and Tools there is more, such as reading a QR code without opening it.") },
  { path: "/practice", title: tr("Practise with exercises"), text: tr("Type the number of one of Sofia Santos's exercises, collect your clues, and check how far your answer is from the solution.") },
  { path: "/help", at: link("/help"), title: tr("Need more?"), text: tr("Help explains every screen, and you can start this tour again from there. Ctrl+K searches files, words and screens. Press ? for all keyboard shortcuts.") },
];
