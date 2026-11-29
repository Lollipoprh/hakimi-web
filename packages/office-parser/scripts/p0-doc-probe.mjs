// P0 probe: cfb can write and re-read an OLE2 compound file carrying the streams
// a Word 97 .doc needs (WordDocument + 1Table with a CLX/piece table).
// This validates the container layer only. Real-corpus extraction coverage
// (design doc section 12.4) still needs real .doc files.
// Run: node packages/office-parser/scripts/p0-doc-probe.mjs
import CFB from 'cfb'

const text = 'Hello Office\r第二段正文\r'
const textBytes = new Uint8Array(Buffer.from(text, 'utf16le'))
const FC_MIN = 1536
const CCP_TEXT = text.length

const wordDocument = new Uint8Array(FC_MIN + textBytes.length)
const dv = new DataView(wordDocument.buffer)
dv.setUint16(0x00, 0xa5ec, true) // wIdent
dv.setUint16(0x02, 0x00c1, true) // nFib = Word 97
dv.setUint16(0x06, 0x0409, true) // lid = en-US
dv.setUint16(0x0a, 1 << 9, true) // flags: fWhichTblStm -> 1Table
dv.setUint32(0x18, FC_MIN, true) // fcMin
dv.setUint32(0x1c, FC_MIN + textBytes.length, true) // fcMac
dv.setUint32(0x4c, CCP_TEXT, true) // ccpText
wordDocument.set(textBytes, FC_MIN)

// CLX = 0x02 Pcdt + lcb + PlcPcd with a single uncompressed UTF-16 piece.
const PLCPCD_SIZE = 12 * 1 + 4
const table = new Uint8Array(1 + 4 + PLCPCD_SIZE)
const tv = new DataView(table.buffer)
table[0] = 0x02
tv.setUint32(1, PLCPCD_SIZE, true)
tv.setUint32(5, 0, true) // CP[0]
tv.setUint32(9, CCP_TEXT, true) // CP[1]
tv.setUint32(13 + 2, FC_MIN, true) // PCD.fc (uncompressed -> raw byte offset)
dv.setUint32(0x01a2, 0, true) // fcClx
dv.setUint32(0x01a6, table.length, true) // lcbClx

const container = CFB.utils.cfb_new({ root: 'Root Entry' })
CFB.utils.cfb_add(container, '/WordDocument', wordDocument)
CFB.utils.cfb_add(container, '/1Table', table)
const bytes = CFB.write(container, { type: 'buffer' })

const parsed = CFB.read(bytes, { type: 'buffer' })
const streams = parsed.FullPaths.filter((p) => p.length > 1)
const wd = CFB.find(parsed, '/WordDocument')
const tb = CFB.find(parsed, '/1Table')
if (!wd || !tb) throw new Error('streams missing after cfb round-trip')
const wdBytes = new Uint8Array(wd.content)
const rdv = new DataView(wdBytes.buffer, wdBytes.byteOffset, wdBytes.byteLength)
const fields = {
  wIdent: '0x' + rdv.getUint16(0x00, true).toString(16),
  nFib: '0x' + rdv.getUint16(0x02, true).toString(16),
  fWhichTblStm: (rdv.getUint16(0x0a, true) >> 9) & 1,
  fcMin: rdv.getUint32(0x18, true),
  fcMac: rdv.getUint32(0x1c, true),
  ccpText: rdv.getUint32(0x4c, true),
  fcClx: rdv.getUint32(0x01a2, true),
  lcbClx: rdv.getUint32(0x01a6, true),
}
if (fields.wIdent !== '0xa5ec' || fields.ccpText !== CCP_TEXT) {
  throw new Error('FIB fields did not survive the round-trip')
}
const decoded = Buffer.from(wdBytes.subarray(FC_MIN)).toString('utf16le')
if (decoded !== text) throw new Error('text payload mismatch')
console.log(JSON.stringify({ streams, fields, decodedOk: true, totalBytes: bytes.length }, null, 2))
