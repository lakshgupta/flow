import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ErrorNotificationStack } from "./ErrorNotificationStack";

describe("ErrorNotificationStack", () => {
  it("shows error notifications and dismisses one with its X button", () => {
    const dismiss = vi.fn();
    render(
      <ErrorNotificationStack
        notifications={[{ id: "home-error", message: "Could not save Home.", onDismiss: dismiss }]}
      />,
    );

    expect(screen.getByRole("region", { name: "Error notifications" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not save Home.");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss error" }));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when there are no notifications", () => {
    render(<ErrorNotificationStack notifications={[]} />);
    expect(screen.queryByRole("region", { name: "Error notifications" })).not.toBeInTheDocument();
  });
});
