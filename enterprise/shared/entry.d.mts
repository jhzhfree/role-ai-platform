export type Destination = { case?: string; issue?: string; view?: 'intake' };
export function readEntry(search: string): Destination;
export function entryQuery(destination: Destination): string;
export function entryUrl(address: string, destination: Destination): string;
