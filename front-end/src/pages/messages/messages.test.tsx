import { createElement } from "react";
import { Provider } from "react-redux";
import { render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { createTestStore } from "../../test/storeTestUtils";
import { MessagesPage } from "./messages";
import { ServerMessageListItem } from "../../stores/types";

global.ResizeObserver = class {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
};

vi.mock("../../stores/store", async () => {
  const { useDispatch, useSelector } =
    await vi.importActual<typeof import("react-redux")>("react-redux");
  return { useAppDispatch: useDispatch, useAppSelector: useSelector };
});

vi.mock("../../utils/apiClient", () => ({
  default: { get: vi.fn().mockResolvedValue({ data: [] }) },
}));

vi.mock("../../providers", () => ({
  useHeaderContent: () => ({
    setHeaderButtons: vi.fn(),
    updateButtonAttributes: vi.fn(),
  }),
  useLoading: () => ({ isLoading: false }),
}));

vi.mock("../../hooks", async () => {
  const actual =
    await vi.importActual<typeof import("../../hooks")>("../../hooks");
  return {
    ...actual,
    useLookup: () => ({ data: [] }),
    useSubscribeEvent: () => {},
  };
});

const renderPage = (messages: ServerMessageListItem[]) => {
  const store = createTestStore({
    messages: {
      messages,
      loading: false,
      error: null,
      changed: false,
      creating: false,
      loadingPreview: false,
    },
    stations: { items: [], loading: false, error: null },
  } as never);

  render(
    <Provider store={store}>
      <MantineProvider>
        <MemoryRouter>
          <MessagesPage />
        </MemoryRouter>
      </MantineProvider>
    </Provider>,
  );
};

const message = (
  overrides: Partial<ServerMessageListItem>,
): ServerMessageListItem =>
  ({
    id: "507f1f77bcf86cd799439011",
    name: "Test message",
    stations: [],
    lastSentTime: new Date("2026-01-01T00:00:00Z"),
    enabled: true,
    migrated: false,
    channelName: "Channel",
    botName: "Bot",
    changed: false,
    ...overrides,
  }) as ServerMessageListItem;

describe("MessagesPage renderer badge", () => {
  it("labels a message the Processing service owns", () => {
    renderPage([message({ migrated: true })]);

    expect(screen.getByText("Processing")).toBeDefined();
    expect(screen.queryByText("Legacy")).toBeNull();
  });

  it("labels a message the legacy generator owns", () => {
    renderPage([message({ migrated: false })]);

    expect(screen.getByText("Legacy")).toBeDefined();
    expect(screen.queryByText("Processing")).toBeNull();
  });
});

/**
 * The Migrate button is the only way to author a migration.
 *
 * `migrated` is set on save, so it cannot be used to open a legacy message as
 * JavaScript — the list page has to offer the action explicitly.
 */
describe("MessagesPage migrate action", () => {
  const migrateButtons = () =>
    screen.queryAllByRole("button", { name: /migrate/i });

  it("offers Migrate for a legacy message", () => {
    renderPage([message({ migrated: false })]);

    expect(migrateButtons()).toHaveLength(1);
  });

  it("does not offer Migrate for a migrated message", () => {
    renderPage([message({ migrated: true })]);

    expect(migrateButtons()).toHaveLength(0);
  });
});
