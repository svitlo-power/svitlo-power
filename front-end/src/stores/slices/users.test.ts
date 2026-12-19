import { fetchUsers } from "../thunks";
import { UserReportMode } from "../types";
import { usersReducer } from "./users";

describe("users slice", () => {
  it("keeps Identity token presence without exposing the stored token", () => {
    const identityUserId = "507f1f77bcf86cd799439011";
    const legacyUserId = "507f1f77bcf86cd799439012";
    const state = usersReducer(
      undefined,
      fetchUsers.fulfilled(
        [
          {
            id: identityUserId,
            name: "identity-reporter",
            isActive: true,
            isReporter: true,
            hasApiKey: true,
            apiKey: null,
            reportMode: UserReportMode.EVENT,
          },
          {
            id: legacyUserId,
            name: "legacy-reporter",
            isActive: true,
            isReporter: true,
            apiKey: "legacy-token",
            reportMode: UserReportMode.EVENT,
          },
        ],
        "request-id",
        undefined,
      ),
    );

    expect(state.users[0]).toMatchObject({
      id: identityUserId,
      apiKey: null,
      hasApiKey: true,
      changed: false,
    });
    expect(state.users[1]).toMatchObject({
      id: legacyUserId,
      apiKey: "legacy-token",
      hasApiKey: true,
      changed: false,
    });
  });
});
