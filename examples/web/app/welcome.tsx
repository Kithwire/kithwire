"use client";

export function WelcomePane() {
  return (
    <div className="empty-state">
      <div style={{ textAlign: "center", maxWidth: 360 }}>
        <h2 style={{ margin: "0 0 8px", fontWeight: 500 }}>Pick a channel</h2>
        <p style={{ margin: 0, color: "var(--text-muted)" }}>
          Select a channel from the sidebar to start chatting. Open this page in
          a second browser tab as the other demo user to see real-time delivery,
          typing indicators, and read receipts.
        </p>
      </div>
    </div>
  );
}
