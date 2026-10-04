import { test, expect } from '@playwright/test';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Open the app in a new browser context, fill the name modal, and connect.
 * Returns { context, page }.
 */
async function connectPeer(browser, name, room = `e2e-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`) {
  const context = await browser.newContext();
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await context.newPage();
  await page.goto(`http://localhost:5173/#room=${encodeURIComponent(room)}`);
  await page.fill('.modal input', name);
  await page.click('button:has-text("Connect")');
  await expect(page.locator('.my-badge')).toContainText(name, { timeout: 10_000 });
  return { context, page };
}

/**
 * Wait for both peers to be mutually visible in each other's peer list.
 */
async function waitForMutualDiscovery(pageA, nameA, pageB, nameB) {
  await expect(pageA.locator('.peer-card', { hasText: nameB })).toBeVisible({ timeout: 15_000 });
  await expect(pageB.locator('.peer-card', { hasText: nameA })).toBeVisible({ timeout: 15_000 });
}

// ─── Test 1: Device discovery, text transfer, and single file transfer ────────

test.describe.configure({ mode: 'serial' });
test.describe('LanShare E2E Tests', () => {
  test('Device discovery, text transfer, and file transfer', async ({ browser }) => {
    const { context: ctxA, page: pageA } = await connectPeer(browser, 'PeerA', 'e2e-transfer');
    const { context: ctxB, page: pageB } = await connectPeer(browser, 'PeerB', 'e2e-transfer');

    // Both peers must see each other (same IP -> same IP-hash room by default)
    await waitForMutualDiscovery(pageA, 'PeerA', pageB, 'PeerB');

    // ── Send text A → B ────────────────────────────────────────────────────
    await pageA.locator('.peer-card', { hasText: 'PeerB' }).click();
    await pageA.click('button:has-text("💬 Text")');
    await pageA.fill('textarea[placeholder*="Type a message"]', 'Hello from Peer A!');
    await pageA.click('button:has-text("Send Text")');

    await expect(pageA.locator('.send-target')).toContainText('PeerB');
    const transferRowB = pageB.locator('.transfer-row').first();
    await expect(transferRowB).toBeVisible({ timeout: 30_000 });
    await expect(transferRowB).toContainText('Text');
    await expect(transferRowB.locator('button:has-text("📋 Copy")')).toBeVisible({ timeout: 15_000 });

    await transferRowB.locator('button:has-text("📋 Copy")').click();
    const clipboardText = await pageB.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toBe('Hello from Peer A!');

    // ── Send single file A → B ─────────────────────────────────────────────
    await pageA.click('button:has-text("📁 Files")');

    const fileChooserPromise = pageA.waitForEvent('filechooser');
    await pageA.click('.dropzone');
    const fileChooser = await fileChooserPromise;

    await fileChooser.setFiles({
      name: 'test-file.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('This is a test file payload!'),
    });

    const fileRowB = pageB.locator('.transfer-row', { hasText: 'test-file.txt' });
    await expect(fileRowB).toBeVisible({ timeout: 15_000 });
    await expect(fileRowB).toContainText('100%', { timeout: 20_000 });
    await expect(fileRowB).toContainText('done', { timeout: 20_000 });

    await ctxA.close();
    await ctxB.close();
  });

  // ─── Test 2: Multi-file transfer (both files arrive successfully) ───────────

  test('Multi-file transfer — all files arrive at 100% done', async ({ browser }) => {
    const { context: ctxA, page: pageA } = await connectPeer(browser, 'MultiA', 'e2e-multi-transfer');
    const { context: ctxB, page: pageB } = await connectPeer(browser, 'MultiB', 'e2e-multi-transfer');

    await waitForMutualDiscovery(pageA, 'MultiA', pageB, 'MultiB');

    // Select target peer on sender side
    await pageA.locator('.peer-card', { hasText: 'MultiB' }).click();
    await pageA.click('button:has-text("📁 Files")');

    // Send two files simultaneously via the file chooser (multiple: true)
    const fileChooserPromise = pageA.waitForEvent('filechooser');
    await pageA.click('.dropzone');
    const fileChooser = await fileChooserPromise;

    await fileChooser.setFiles([
      {
        name: 'alpha.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Content of alpha file'),
      },
      {
        name: 'beta.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Content of beta file'),
      },
    ]);

    // Both files should arrive on Peer B, each reaching 100% done.
    // We check for each file independently with generous timeouts because the
    // serialized negotiation means the second file waits for the first offer/answer.
    const alphaRow = pageB.locator('.transfer-row', { hasText: 'alpha.txt' });
    const betaRow  = pageB.locator('.transfer-row', { hasText: 'beta.txt' });

    await expect(alphaRow).toBeVisible({ timeout: 20_000 });
    await expect(betaRow).toBeVisible({ timeout: 20_000 });

    await expect(alphaRow).toContainText('done', { timeout: 30_000 });
    await expect(betaRow).toContainText('done', { timeout: 30_000 });

    // Neither row should show an error status
    await expect(alphaRow).not.toContainText('error');
    await expect(betaRow).not.toContainText('error');

    await ctxA.close();
    await ctxB.close();
  });

  test('Chat stays deliverable when another peer is selected', async ({ browser }) => {
    const { context: ctxA, page: pageA } = await connectPeer(browser, 'ChatA', 'e2e-chat');
    const { context: ctxB, page: pageB } = await connectPeer(browser, 'ChatB', 'e2e-chat');
    const { context: ctxC, page: pageC } = await connectPeer(browser, 'ChatC', 'e2e-chat');

    await waitForMutualDiscovery(pageA, 'ChatA', pageB, 'ChatB');
    await expect(pageA.locator('.peer-card', { hasText: 'ChatC' })).toBeVisible({ timeout: 15_000 });

    await pageB.click('button:has-text("💬 Chat")');
    await expect(pageB.locator('.chat-peer-picker .peer-card', { hasText: 'ChatA' })).toBeVisible({ timeout: 10_000 });
    await expect(pageB.locator('.chat-peer-picker .peer-card', { hasText: 'ChatC' })).toBeVisible({ timeout: 10_000 });

    // Select ChatC, then send from ChatA. ChatB must still render ChatA's message.
    await pageB.locator('.chat-peer-picker .peer-card', { hasText: 'ChatC' }).click();
    await pageA.click('button:has-text("💬 Chat")');
    await pageA.locator('.chat-peer-picker .peer-card', { hasText: 'ChatB' }).click();
    await pageA.locator('.chat-input').fill('Message while another peer is selected');
    await pageA.locator('.chat-send').click();

    const chatAConversation = pageB.locator('.chat-panel').filter({ hasText: 'ChatA' });
    await expect(chatAConversation).toContainText('Message while another peer is selected', { timeout: 20_000 });

    // Verify a normal file transfer still completes after the chat interaction.
    await pageA.click('button:has-text("⚡ Transfer")');
    await pageA.locator('.peer-card', { hasText: 'ChatB' }).click();
    await pageA.click('button:has-text("📁 Files")');
    const fileChooserPromise = pageA.waitForEvent('filechooser');
    await pageA.click('.dropzone');
    await (await fileChooserPromise).setFiles({
      name: 'chat-followup.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('file transfer after chat'),
    });

    await expect(pageB.locator('.transfer-row', { hasText: 'chat-followup.txt' })).toContainText('done', { timeout: 30_000 });

    await ctxA.close();
    await ctxB.close();
    await ctxC.close();
  });

  // ─── Test 3: Private room via Receive Mode link ─────────────────────────────
  //
  // Flow:
  //   1. Receiver opens the app normally (no hash params) → IP-hash room.
  //   2. Receiver clicks "Receive Mode" → app re-registers with roomId = own peerId,
  //      and shows a link: http://host/#receive=<peerId>.
  //   3. Sender opens that link → registers with roomId = <peerId>.
  //   4. Both are now in the same private room and can see each other.
  //   5. Sender pushes a file; receiver gets it.

  test('Private room via Receive Mode link — sender finds receiver and transfers file', async ({ browser }) => {
    // ── Receiver: connect on plain URL ───────────────────────────────────────
    const { context: ctxReceiver, page: pageReceiver } = await connectPeer(browser, 'Receiver');

    // Open Receive Mode modal — this triggers re-registration into the private room
    await pageReceiver.click('button:has-text("Receive Mode")');

    // Wait for the modal to appear and extract the receive URL from it
    const receiveUrlLocator = pageReceiver.locator('.modal .modal-overlay, .modal-overlay .modal').last()
      // The receive URL is rendered in a <div> with green monospace text
      .locator('div[style*="font-family"]');

    // Broader selector: the URL is the only green-colored monospace text in the modal overlay
    const receiveUrlEl = pageReceiver.locator('.modal-overlay div[style*="font-family"]').last();
    await expect(receiveUrlEl).toBeVisible({ timeout: 5_000 });
    const receiveUrl = await receiveUrlEl.textContent();

    // Close the modal
    await pageReceiver.keyboard.press('Escape');

    // The receive URL must contain #receive=
    expect(receiveUrl).toMatch(/#receive=[0-9a-f-]{36}/);

    // ── Sender: open the receive link directly ────────────────────────────────
    const ctxSender = await browser.newContext();
    await ctxSender.grantPermissions(['clipboard-read', 'clipboard-write']);
    const pageSender = await ctxSender.newPage();

    // Navigate to the receive URL (this puts sender in the private room)
    await pageSender.goto(receiveUrl.trim());
    await pageSender.fill('.modal input', 'Sender');
    await pageSender.click('button:has-text("Connect")');
    await expect(pageSender.locator('.my-badge')).toContainText('Sender', { timeout: 10_000 });

    // Both peers must discover each other in the private room
    await expect(pageSender.locator('.peer-card', { hasText: 'Receiver' })).toBeVisible({ timeout: 20_000 });
    await expect(pageReceiver.locator('.peer-card', { hasText: 'Sender' })).toBeVisible({ timeout: 20_000 });

    // ── Sender pushes a file to Receiver ─────────────────────────────────────
    await pageSender.locator('.peer-card', { hasText: 'Receiver' }).click();
    await pageSender.click('button:has-text("📁 Files")');

    const fileChooserPromise = pageSender.waitForEvent('filechooser');
    await pageSender.click('.dropzone');
    const fileChooser = await fileChooserPromise;

    await fileChooser.setFiles({
      name: 'private-transfer.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Secret payload over private room'),
    });

    const fileRow = pageReceiver.locator('.transfer-row', { hasText: 'private-transfer.txt' });
    await expect(fileRow).toBeVisible({ timeout: 20_000 });
    await expect(fileRow).toContainText('done', { timeout: 30_000 });
    await expect(fileRow).not.toContainText('error');

    await ctxReceiver.close();
    await ctxSender.close();
  });
});
