import { spawn } from "node:child_process";

export interface NotificationPayload {
  title: string;
  message: string;
  url?: string;
}

export async function sendDesktopNotification(payload: NotificationPayload): Promise<void> {
  if (process.platform !== "win32") return;
  const script = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$text = $xml.GetElementsByTagName("text")
$text[0].AppendChild($xml.CreateTextNode(${JSON.stringify(payload.title)})) | Out-Null
$text[1].AppendChild($xml.CreateTextNode(${JSON.stringify(payload.message)})) | Out-Null
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("opencode-agent-platform").Show($toast)
`;
  await new Promise<void>((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-Command", script], {
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("close", () => resolve());
    child.on("error", () => resolve());
  });
}

export async function sendWebhook(url: string, payload: unknown): Promise<void> {
  try {
    await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    // best effort
  }
}
