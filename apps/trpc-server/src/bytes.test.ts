import { describe, expect, it } from "vitest";
import { withBytesJson } from "./bytes.ts";

describe("withBytesJson", () => {
  it.each([
    ["a Buffer", Buffer.from([1, 2, 255])],
    ["a Uint8Array", new Uint8Array([1, 2, 255])],
  ])("sends %s in the form that clients expect", (_type, bytes) => {
    const sent = { type: "Buffer", data: [1, 2, 255] };
    const entry = withBytesJson({ ciphertext: bytes, iv: bytes });
    expect(JSON.parse(JSON.stringify(entry))).toEqual({
      ciphertext: sent,
      iv: sent,
    });
  });

  it("keeps the bytes of a deleted entry null", () => {
    expect(withBytesJson({ ciphertext: null, iv: null })).toEqual({
      ciphertext: null,
      iv: null,
    });
  });
});
