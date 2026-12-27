import { expect, it } from "vitest";
import { howText } from "./how";

it("writes how a place was found as a sentence", () => {
  expect(howText("marked place in the address (!3d !4d)")).toBe("Marked place in the address (!3d !4d)");
  expect(howText("middle of the map (@), not a marked place")).toBe("Middle of the map (@), not a marked place");
  expect(howText("place in the address (plus code 7HRG7GQ8+X2)")).toBe("Place in the address (Plus code 7HRG7GQ8+X2)");
  expect(howText("stop 2 of the route")).toBe("Stop 2 of the route");
  expect(howText("")).toBe("");
});
