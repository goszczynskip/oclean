// What reaches the plugin of a value the CLI prints: its JSON, parsed back.
export const overTheWire = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
