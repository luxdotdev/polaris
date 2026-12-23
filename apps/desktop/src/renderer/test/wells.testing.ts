const OUTLINE = /(^|\s)(border|ring-1)(\s|$)/;

/** How the well around `element` is drawn: with its own outline, and on the raised surface's tone. */
export const wellAround = (element: Element) => {
  const well = element.closest(".bg-well");

  if (well === null) throw new Error("not in a well");

  return {
    outlined: OUTLINE.test(well.className),
    raised: well.closest('[data-surface="raised"]') !== null,
  };
};
