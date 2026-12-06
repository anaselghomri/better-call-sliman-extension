async function ask() {
  const msg = document.getElementById("msg");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    msg.textContent = "Done. You can close this tab and press Speak in the side panel.";
  } catch {
    msg.textContent = "Access was blocked. Click the lock icon in the address bar, allow the microphone, then try again.";
  }
}
document.getElementById("ask").onclick = ask;
ask();
