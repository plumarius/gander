/** The data ends in the middle of a value, or uses an encoding that is not known. The reader of each record or table catches it. */
export class BadData extends Error {}
