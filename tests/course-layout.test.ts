import { describe, expect, it } from "vitest";
import { courseLayout, elapsedLabel } from "../src/presentation/course-layout";

describe("classroom geometry", () => {
  it("reserves a stable desktop rail and quarter-height feedback area", () => {
    const size = courseLayout(1728, 964, null, null, true);
    expect(size).toMatchObject({ railWidth: 456, feedback: 230, stacked: false, bottom: 0 });
    expect(courseLayout(1728, 964, null, null, false)).toEqual(size);
  });
  it("bounds remembered dimensions when moving to a smaller window", () => {
    const size = courseLayout(920, 640, 400, 460, true);
    expect(size.railWidth).toBe(size.maxRail);
    expect(size.feedback).toBe(size.maxDock);
    expect(920 - size.railWidth).toBeGreaterThanOrEqual(450);
    expect(courseLayout(920, 640, 0, 0, true)).toMatchObject({ feedback: 158, railWidth: 288 });
  });
  it("frees space for the course when a narrow rail is collapsed", () => {
    expect(courseLayout(660, 670, 400, 450, true)).toMatchObject({ stacked: true, bottom: 241 });
    expect(courseLayout(660, 670, 400, 450, false).bottom).toBe(0);
  });
  it("keeps the timer readable across a long lecture", () => {
    expect(elapsedLabel(-1)).toBe("00:00");
    expect(elapsedLabel(3599999)).toBe("59:59");
    expect(elapsedLabel(3601000)).toBe("01:00:01");
  });
});
