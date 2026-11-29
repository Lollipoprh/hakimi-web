// P0 benchmark: cost of the self-built docx pipeline (fflate whitelist unzip +
// fast-xml-parser preserveOrder) at the document.xml limit from design doc
// section 8. A 25MB docx is mostly media; the CPU cost lives in document.xml.
// Run: node --max-old-space-size=8192 packages/office-parser/scripts/p0-bench-docx.mjs
import { strToU8, unzipSync, zipSync } from 'fflate'
import { XMLParser } from 'fast-xml-parser'

function randomText(len) {
  let s = ''
  while (s.length < len) s += Math.random().toString(36).slice(2)
  return s.slice(0, len)
}

function buildXml(paragraphs) {
  const parts = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>']
  for (let i = 0; i < paragraphs; i++) {
    parts.push(`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">${randomText(60)}</w:t></w:r></w:p>`)
  }
  parts.push('<w:sectPr/></w:body></w:document>')
  return parts.join('')
}

function measure(label, paragraphs) {
  const xml = buildXml(paragraphs)
  const xmlBytes = strToU8(xml)
  const t0 = performance.now()
  const zipped = zipSync(
    {
      'word/document.xml': xmlBytes,
      'word/styles.xml': strToU8('<w:styles/>'),
      '[Content_Types].xml': strToU8('<Types/>'),
    },
    { level: 6 },
  )
  const zipMs = Math.round(performance.now() - t0)

  const t1 = performance.now()
  const entries = unzipSync(zipped, {
    filter: (file) => ['word/document.xml', 'word/styles.xml'].includes(file.name),
  })
  const unzipMs = Math.round(performance.now() - t1)

  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    trimValues: false,
    parseTagValue: false,
    removeNSPrefix: true,
    ignoreDeclaration: true,
    ignorePiTags: true,
  })
  const t2 = performance.now()
  const tree = parser.parse(Buffer.from(entries['word/document.xml']).toString('utf8'))
  const parseMs = Math.round(performance.now() - t2)

  const result = {
    label,
    paragraphs,
    xmlMB: +(xmlBytes.length / 1024 / 1024).toFixed(2),
    zipMB: +(zipped.length / 1024 / 1024).toFixed(2),
    zipMs,
    unzipMs,
    parseMs,
    topLevelNodes: tree.length,
    heapMB: +(process.memoryUsage().heapUsed / 1024 / 1024).toFixed(0),
  }
  console.log(JSON.stringify(result))
  return result
}

const probe = measure('probe', 20000)
const xmlBytesPerParagraph = (probe.xmlMB * 1024 * 1024) / 20000
for (const targetXmlMB of [20, 40]) {
  measure(`xml-${targetXmlMB}MB`, Math.round((targetXmlMB * 1024 * 1024) / xmlBytesPerParagraph))
}
