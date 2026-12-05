import { vi } from "vitest";

vi.mock(
    import("@platform/datetime.js"),
    () => import("@platform/datetime.node.js"),
);

vi.mock(import("@platform/gettext.js"), () => ({ _: (text: string) => text }));

vi.mock(import("@platform/logger.js"), () => ({
    info: vi.fn(console.log),
    warn: vi.fn(console.warn),
    error: vi.fn(console.error),
    exception: vi.fn(console.error),
}));
