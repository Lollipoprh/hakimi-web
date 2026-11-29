import type { ParsedDocument } from './model'

const documentBlockStarts = new WeakMap<ParsedDocument, readonly number[]>()

export function registerDocumentBlockStarts(
  document: ParsedDocument,
  starts: readonly number[],
): void {
  documentBlockStarts.set(document, starts)
}

export function getDocumentBlockStarts(document: ParsedDocument): number[] {
  return [...(documentBlockStarts.get(document) ?? [])]
}
