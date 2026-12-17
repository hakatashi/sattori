import { describe, expect, it } from "vitest";
import { formatParseErrorVersionLabel } from "./analytics.js";

describe("formatParseErrorVersionLabel", () => {
  it("版番号を16進4桁で添える", () => {
    expect(formatParseErrorVersionLabel("T6RP", 0x0201)).toBe("T6RP 0x0201");
    expect(formatParseErrorVersionLabel("T7RP", 5)).toBe("T7RP 0x0005");
  });

  it("版番号が無ければマジックだけ", () => {
    expect(formatParseErrorVersionLabel("T6RP", null)).toBe("T6RP");
    expect(formatParseErrorVersionLabel("t20r", undefined)).toBe("t20r");
  });
});
