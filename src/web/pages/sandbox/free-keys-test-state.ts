import type { FreeKeyTest } from "../../../shared/dto/sandbox-free-keys";

/** The live result of one provider test: running, or the answer. */
export type TestState = "running" | FreeKeyTest;
