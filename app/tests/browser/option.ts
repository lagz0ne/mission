/**
 * The option of `box` that sends `value`, as a person's pick sends it. Read from its value, not from its `value`
 * attribute: Preact leaves that attribute out when the option's text is the same.
 */
export const optionOf = (box: Element | null | undefined, value: string) =>
  [...(box?.querySelectorAll("option") ?? [])].find((one) => one.value === value);
