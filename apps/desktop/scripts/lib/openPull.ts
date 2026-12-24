/**
 * Opens a pull request in Review by its URL, as anyone could wherever it is listed: once
 * reviewed it sits in the closed Reviewed group (ADR 0038), once merged in no list at all.
 */
import type { Page } from "playwright-core";

export const openPullByUrl = async (page: Page, repo: string, number: number) => {
  await page.getByRole("radio", { name: /^Review/ }).click();

  const back = page.getByRole("button", { name: "Pull requests" });

  if ((await back.count()) > 0) await back.click();
  await page.getByTestId("review-by-url").click();
  await page.getByTestId("review-by-url-input").fill(`https://github.com/${repo}/pull/${number}`);
  await page.keyboard.press("Enter");
  await page
    .getByTestId("pull-review-subject")
    .filter({ hasText: `#${number}` })
    .waitFor();
};
