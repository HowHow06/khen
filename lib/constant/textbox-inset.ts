/**
 * PowerPoint keeps text 0.1in away from the left and right edges of a text
 * box unless the PPTX sets `lIns`/`rIns`, and ours sets neither. Text
 * therefore wraps 0.2in before the full box width. In points, like the
 * `margin` option it stands in for.
 *
 * The CLI and web overflow checks and both previews must all apply it, or
 * they show a line as fitting that PowerPoint wraps. The top and bottom
 * insets are equal and do not affect wrapping, so they are not modelled.
 */
export const DEFAULT_TEXTBOX_SIDE_INSET_PT = 7.2;
