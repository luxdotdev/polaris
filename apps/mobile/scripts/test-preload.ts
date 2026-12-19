/**
 * Mobile test preload: every keyed store is cleared after each test, so none carries one test's
 * records into the next. Tracking starts before any store's module loads.
 */
import { clearStores, trackStores } from "@polaris/view-state/testing";
import { afterEach } from "bun:test";

trackStores();

afterEach(clearStores);
