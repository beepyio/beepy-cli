import { describe, expect, it } from "vitest";
import { createBeepyClient, DEFAULT_BASE_URL, SDK_VERSION } from "../src/index.js";

function recordingFetch(body: unknown = {}) {
  const requests: Request[] = [];
  const fetch = (request: Request): Promise<Response> => {
    requests.push(request);
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  };
  return { requests, fetch };
}

describe("createBeepyClient", () => {
  it("calls the public API with the key as a Bearer token", async () => {
    const { requests, fetch } = recordingFetch({ id: "key-1" });
    const client = createBeepyClient({ apiKey: "bpy_test_example", fetch });

    const { data, error } = await client.GET("/v1/key");

    expect(error).toBeUndefined();
    expect(data).toEqual({ id: "key-1" });
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.url).toBe(`${DEFAULT_BASE_URL}/v1/key`);
    expect(request?.headers.get("Authorization")).toBe("Bearer bpy_test_example");
    expect(request?.headers.get("User-Agent")).toBe(`beepy-sdk-ts/${SDK_VERSION}`);
  });

  it("uses an own address without a trailing slash and puts the caller's product token first", async () => {
    const { requests, fetch } = recordingFetch();
    const client = createBeepyClient({
      apiKey: "  bpy_test_example  ",
      baseUrl: "http://localhost:8000/",
      userAgent: "beepy-cli/1.2.3",
      fetch,
    });

    await client.GET("/v1/key");

    const [request] = requests;
    expect(request?.url).toBe("http://localhost:8000/v1/key");
    expect(request?.headers.get("Authorization")).toBe("Bearer bpy_test_example");
    expect(request?.headers.get("User-Agent")).toBe(`beepy-cli/1.2.3 beepy-sdk-ts/${SDK_VERSION}`);
  });

  it("refuses an empty key", () => {
    expect(() => createBeepyClient({ apiKey: "   " })).toThrow(TypeError);
  });
});
