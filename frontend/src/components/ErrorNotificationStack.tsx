import { X } from "lucide-react";

export type ErrorNotification = {
  id: string;
  message: string;
  onDismiss: () => void;
};

type ErrorNotificationStackProps = {
  notifications: ErrorNotification[];
};

/**
 * Fixed error notifications at the bottom of the app. They float above the
 * layout so a new error never shifts or flickers the document content.
 */
export function ErrorNotificationStack({ notifications }: ErrorNotificationStackProps) {
  if (notifications.length === 0) {
    return null;
  }

  return (
    <div className="app-error-notifications" role="region" aria-label="Error notifications">
      {notifications.map((notification) => (
        <div key={notification.id} className="app-error-notification status-line status-line-error" role="alert">
          <span className="app-error-notification-message">{notification.message}</span>
          <button
            type="button"
            className="app-error-notification-dismiss"
            aria-label="Dismiss error"
            title="Dismiss error"
            onClick={notification.onDismiss}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
