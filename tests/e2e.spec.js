import { test, expect } from '@playwright/test';

test.describe('LanShare E2E Tests', () => {
  test('Device discovery, text transfer, and file transfer', async ({ browser }) => {
    // We create two separate browser contexts to simulate two different devices
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();

    // Context A (Sender) must be granted clipboard permissions
    await contextA.grantPermissions(['clipboard-read', 'clipboard-write']);
    // Context B (Receiver) must be granted clipboard permissions
    await contextB.grantPermissions(['clipboard-read', 'clipboard-write']);

    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    // 1. Peer A connects
    await pageA.goto('http://localhost:5173');
    await pageA.fill('.modal input', 'Peer A');
    await pageA.click('button:has-text("Connect")');
    await expect(pageA.locator('.my-badge')).toContainText('Peer A');

    // 2. Peer B connects
    await pageB.goto('http://localhost:5173');
    await pageB.fill('.modal input', 'Peer B');
    await pageB.click('button:has-text("Connect")');
    await expect(pageB.locator('.my-badge')).toContainText('Peer B');

    // 3. Device Discovery: They should see each other
    await expect(pageA.locator('.peer-card', { hasText: 'Peer B' })).toBeVisible();
    await expect(pageB.locator('.peer-card', { hasText: 'Peer A' })).toBeVisible();

    // 4. Send Text from Peer A to Peer B
    await pageA.locator('.peer-card', { hasText: 'Peer B' }).click(); // Select Peer B
    await pageA.click('button:has-text("💬 Text")'); // Switch to Text tab
    await pageA.fill('textarea[placeholder*="Type a message"]', 'Hello from Peer A!');
    await pageA.click('button:has-text("Send Text")');

    // 5. Peer B receives Text
    // On desktop, the transfers panel is always visible so we don't need to click a tab.
    // Check if transfer row shows up with "Text" and completes
    const transferRowB = pageB.locator('.transfer-row').first();
    await expect(transferRowB).toBeVisible();
    await expect(transferRowB).toContainText('Text');
    // Copy button should appear when done
    await expect(transferRowB.locator('button:has-text("📋 Copy")')).toBeVisible({ timeout: 10000 });

    // Click copy on Peer B to verify clipboard integration
    await transferRowB.locator('button:has-text("📋 Copy")').click();
    const clipboardText = await pageB.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toBe('Hello from Peer A!');

    // 6. Send File from Peer A to Peer B
    await pageA.click('button:has-text("📁 Files")'); // Switch to File tab
    
    // We can simulate file upload by setting the input element
    const fileChooserPromise = pageA.waitForEvent('filechooser');
    // Click the dropzone to open file chooser
    await pageA.click('.dropzone');
    const fileChooser = await fileChooserPromise;
    
    await fileChooser.setFiles({
      name: 'test-file.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('This is a test file payload!')
    });

    // 7. Peer B receives File
    // Peer B should see the file transfer row and it should reach 100% and show "done"
    const fileTransferRowB = pageB.locator('.transfer-row', { hasText: 'test-file.txt' });
    await expect(fileTransferRowB).toBeVisible();
    await expect(fileTransferRowB).toContainText('100%');
    await expect(fileTransferRowB).toContainText('done');

    // Close contexts
    await contextA.close();
    await contextB.close();
  });
});
