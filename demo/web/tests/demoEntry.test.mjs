import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../src')
const cache = new Map()
const effects = []
const hooks = {
  ...React,
  useEffect(effect, deps) { effects.push({ effect, deps }) },
  useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
}
// Tiny CommonJS loader: transpiles the site's own .ts/.tsx on demand, real packages come from node_modules.
function load(file) {
  if (cache.has(file)) return cache.get(file).exports
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const module = { exports: {} }
  cache.set(file, module)
  const req = (name) => {
    if (name === 'react') return hooks
    if (['./App', './site/Landing', './story/AcrossDomains'].includes(name)) return { default: () => null }
    if (name.startsWith('.')) {
      const base = resolve(dirname(file), name)
      for (const ext of ['.ts', '.tsx']) { try { readFileSync(base + ext); return load(base + ext) } catch { /* next */ } }
    }
    return require(name)
  }
  Function('require', 'module', 'exports', code)(req, module, module.exports)
  return module.exports
}
const { STUDIO_ONLINE_URL, TRACE_CONSOLE_URL } = load(resolve(root, 'lib/studioConfig.ts'))
const entry = load(resolve(root, 'site/DemoEntry.tsx'))
const copy = load(resolve(root, 'site/content.ts')).STUDIO_COPY
const html = (el) => renderToStaticMarkup(el)
const custom = () => html(React.createElement(entry.default))
const chooser = () => html(React.createElement(entry.DemoChooserView))
const text = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ')
const links = (out) => [...out.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)]
const card = (out, title) => {
  const link = links(out).find((match) => text(match[2]).includes(title))
  assert.ok(link, title + ' link is present')
  return link
}

test('the entry pages are English only: plain strings, no language switch, no Chinese', () => {
  const walk = (o, path) => Object.entries(o).forEach(([k, v]) => {
    if (typeof v === 'string') { assert.ok(v.trim(), path + '.' + k); assert.doesNotMatch(v, /[\u3400-\u9fff]/) } else walk(v, path + '.' + k)
  })
  walk(copy, 'STUDIO_COPY')
  for (const out of [chooser(), custom()]) {
    assert.doesNotMatch(out, /aria-pressed|role="group"|[\u3400-\u9fff]|>EN<|Language/, 'no language switch anywhere')
  }
})

test('chooser cards use the agreed plain-language names (the same as TRACE Studio online)', () => {
  assert.equal(copy.chooser.existingTitle, 'Try recorded HSE examples')
  assert.equal(copy.chooser.customTitle, 'Generate a custom workflow plan')
  assert.equal(copy.chooser.pluginTitle, 'Check a log or connect your team’s computers')
})

test('chooser offers exactly three cards, in order: recorded examples, plan generator, TRACE Console', () => {
  const hrefs = links(chooser()).map((match) => match[1].match(/href="([^"]+)"/)[1]).filter((href) => href !== '#/')
  assert.deepEqual(hrefs, ['#/demo?scenario=hse', STUDIO_ONLINE_URL, TRACE_CONSOLE_URL])
})

test('chooser custom plan card links directly to the online app in the same tab', () => {
  const link = card(chooser(), copy.chooser.customTitle)
  assert.equal(link[1].match(/href="([^"]+)"/)[1], STUDIO_ONLINE_URL)
  assert.doesNotMatch(link[1], /\btarget=/)
  assert.ok(text(link[2]).includes(copy.chooser.customBody))
  assert.ok(text(link[2]).includes(copy.chooser.customCta))
  assert.ok(text(link[2]).includes('Runs online'))
  assert.match(copy.chooser.customBody, /simulated, not real site data/i, 'the generated plan is labelled as simulated')
  assert.doesNotMatch(text(link[2]), /desktop|on your computer/i)
})

test('chooser recorded-examples card keeps its HSE route and says the data is synthetic', () => {
  const link = card(chooser(), copy.chooser.existingTitle)
  assert.equal(link[1].match(/href="([^"]+)"/)[1], '#/demo?scenario=hse')
  assert.ok(text(link[2]).includes(copy.chooser.existingBody))
  assert.ok(text(link[2]).includes(copy.chooser.existingCta))
  assert.match(copy.chooser.existingBody, /synthetic dataset and are for demo purposes only/)
})

test('chooser plugin card links to the TRACE Console in the same tab', () => {
  const link = card(chooser(), copy.chooser.pluginTitle)
  assert.equal(link[1].match(/href="([^"]+)"/)[1], TRACE_CONSOLE_URL)
  assert.doesNotMatch(link[1], /target=/)
  assert.ok(text(link[2]).includes(copy.chooser.pluginBody))
  assert.ok(text(link[2]).includes(copy.chooser.pluginCta))
})

test('legacy custom route renders the redirect component and replaces the location on mount', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const calls = []
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    location: { hash: '#/demo/custom', replace: (url) => calls.push(url) },
  } })
  try {
    const Router = load(resolve(root, 'Router.tsx')).default
    effects.length = 0
    const route = Router()
    assert.equal(route.type, entry.default)
    const out = html(route)
    assert.deepEqual(calls, [], 'rendering does not navigate before mount')
    assert.match(out, /<h1>Opening the online version\.\.\.<\/h1>/)
    const link = card(out, 'Open the online version')
    assert.equal(link[1].match(/href="([^"]+)"/)[1], STUDIO_ONLINE_URL)
    assert.doesNotMatch(link[1], /\btarget=/)
    const redirect = effects.at(-1)
    assert.deepEqual(redirect.deps, [], 'redirect runs on mount')
    redirect.effect()
    assert.deepEqual(calls, [STUDIO_ONLINE_URL])
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else delete globalThis.window
  }
})

test('each demo entry page has exactly one main heading', () => {
  for (const out of [chooser(), custom()]) {
    assert.equal((out.match(/<h1\b/g) || []).length, 1)
  }
})

test('the recorded demo logo goes back to the demo chooser; the mobile fallback still goes to the project site', () => {
  const app = readFileSync(resolve(root, 'App.tsx'), 'utf8')
  const logo = app.match(/<a\b([^>]*)>\s*<div className="bezel p-1/)
  assert.ok(logo, 'header logo link found')
  assert.match(logo[1], /href="#\/demo"/)
  assert.match(logo[1], /aria-label="TRACE home: choose a demo"/)
  assert.match(logo[1], /focus-visible:ring-2/)
  assert.match(app, /<a href="#\/"\s+className="mt-7 inline-flex/, 'mobile fallback button keeps its project-site link')
})
