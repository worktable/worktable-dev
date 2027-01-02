import { memo, useMemo, useState } from "react"
import { ActivityIndicator, Image, Pressable, Text, View } from "react-native"
import { WebView } from "react-native-webview"
import { svgPictureAlt } from "../../../packages/types/src/markdown"
import { svgPicture } from "../../../packages/ui/src/lib/svg-picture"
import { getWorktableMermaidConfig } from "../../../packages/ui/src/theme/mermaid-config"
import { FullScreen, ViewerTop, layout, useColors } from "./ui"

// The package is part of the APK. Neither the diagram nor the engine loads
// from the workspace. No session, file permissions or native commands.
function literal(value: unknown) {
  return JSON.stringify(value).replaceAll("<", "\\u003c")
}
// Android may temporarily detach WebViews while another screen is on top.
// Once the inline diagram is ready, keep a local raster in this component.
// A diagram that can't be rasterized stays in the original sandboxed view.
const inlineSnapshot = `
 const shape=el.querySelector("svg");
 const rect=shape.getBoundingClientRect();
 if(rect.width < 1 || rect.height < 1) return;
 const scale=Math.min(3,1440/rect.width,1260/rect.height);
 const canvas=document.createElement("canvas");
 canvas.width=Math.ceil(rect.width*scale);
 canvas.height=Math.ceil(rect.height*scale);
 const copy=shape.cloneNode(true);
 copy.setAttribute("width",rect.width);
 copy.setAttribute("height",rect.height);
 const bitmap=new Image();
 bitmap.onload=()=>{
   try {
     canvas.getContext("2d").drawImage(bitmap,0,0,canvas.width,canvas.height);
     const png=canvas.toDataURL("image/png");
     if (png.length<1500000) report(png);
   } catch {}
 };
 bitmap.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(new XMLSerializer().serializeToString(copy));
`
// An SVG's drawing is an image, so nothing in it runs or loads.
const pictureSnapshot = `
 const scale=Math.min(3,1440/el.width,1260/el.height);
 const canvas=document.createElement("canvas");
 canvas.width=Math.ceil(el.width*scale);
 canvas.height=Math.ceil(el.height*scale);
 try {
   canvas.getContext("2d").drawImage(el,0,0,canvas.width,canvas.height);
   const png=canvas.toDataURL("image/png");
   if (png.length<1500000) report(png);
 } catch {}
`
// Opened on its own, a drawing is as large as the screen can show all of it, and
// never smaller than in the text.
const opened = (width: number, height: number) =>
  `max(${width}px,calc(100vh*${width / height}))`
const openedDiagram = `
 const {style,viewBox:{baseVal:box}}=el.firstElementChild;
 style.margin="auto";
 if(box.width && box.height)
   style.maxWidth="max("+box.width+"px,calc(100vh*"+box.width/box.height+"))";
`
const inline = (height: number) => Math.max(55, Math.min(420, height))
interface Drawing {
  code: string
  /** An `svg` block, not Mermaid. */
  svg?: boolean
}
function Render({ code, svg, full = false }: Drawing & { full?: boolean }) {
  const c = useColors()
  const source = useMemo(() => {
    const page = [
      '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=6">',
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:\">",
      "<style>body{padding:0;margin:0;background:",
      c.chat,
      ";color:",
      c.ink,
      "}svg,img{width:100%;height:auto;display:block}#view{pointer-events:none}</style>",
    ]
    const report = [
      "const report=n=>window.ReactNativeWebView.postMessage(String(n));",
      // The page can be ready before the phone has given it a width. Its
      // height is 0 until then, which doesn't mean the drawing is broken.
      "const measured=(el,then)=>{const root=document.documentElement;",
      "const measure=()=>{report(Math.ceil(el.getBoundingClientRect().height)||-1);then()};",
      "if(root.clientWidth)return measure();",
      "const sized=new ResizeObserver(()=>{if(root.clientWidth){sized.disconnect();measure()}});",
      "sized.observe(root)};",
    ].join("")
    if (svg) {
      const picture = svgPicture(code, c.dark ? "dark" : "light")
      if (!picture) return
      return {
        html: [
          ...page,
          `<img id="view" alt="" style="max-width:${
            full ? opened(picture.width, picture.height) : picture.width + "px"
          };margin:auto"><script>`,
          report,
          'const el=document.getElementById("view");el.onerror=()=>report(-1);',
          "el.onload=()=>measured(el,()=>{",
          full ? "" : pictureSnapshot,
          "});el.src=",
          literal(picture.src),
          "</script>",
        ].join(""),
      }
    }
    if (code.length > 32000) return
    const engine: string = require("../.expo/diagram-engine")
    const config = getWorktableMermaidConfig(c.dark ? "dark" : "light")
    return {
      html: [
        ...page,
        '<div id="view"></div><script>',
        engine,
        "\n</script><script>",
        report,
        "try {mermaid.initialize(",
        literal({
          ...config,
          htmlLabels: false,
          maxTextSize: 32000,
          maxEdges: 300,
          suppressErrorRendering: true,
        }),
        ");",
        'mermaid.render("diagram",',
        literal(code),
        ').then(({svg})=>{const el=document.getElementById("view");el.innerHTML=svg;',
        full ? openedDiagram : "",
        "measured(el,()=>{",
        full ? "" : inlineSnapshot,
        "})}).catch(()=>report(-1))} catch{report(-1)}",
        "</script>",
      ].join(""),
    }
  }, [c, code, full, svg])
  const [drawn, draw] = useState<{
    source: typeof source
    /** Its height, or -1 when it can't be drawn. */
    size: number
    /** What it was drawn on. */
    paper: string
    snapshot?: string
  }>()
  const size = (drawn?.source === source && drawn?.size) || 0
  const sized = (size: number) => draw({ source, size, paper: c.chat })
  if (!source || size < 0)
    return (
      <Text selectable style={[layout.detail, { color: c.reading }]}>
        {code}
      </Text>
    )
  const picture = drawn?.snapshot && (
    <Image
      accessibilityIgnoresInvertColors
      source={{ uri: drawn.snapshot }}
      resizeMode="contain"
      style={{
        width: "100%",
        height: inline(drawn.size),
        backgroundColor: drawn.paper,
      }}
    />
  )
  if (picture && size) return picture
  return (
    <View
      style={full ? layout.fill : { height: drawn ? inline(drawn.size) : 115 }}
    >
      <WebView
        source={source}
        originWhitelist={["*"]}
        style={{ backgroundColor: c.chat }}
        allowFileAccess={false}
        automaticallyAdjustContentInsets={false}
        allowUniversalAccessFromFileURLs={false}
        mixedContentMode="never"
        domStorageEnabled={false}
        thirdPartyCookiesEnabled={false}
        javaScriptCanOpenWindowsAutomatically={false}
        geolocationEnabled={false}
        onShouldStartLoadWithRequest={(req) =>
          req.url === "about:blank" || req.url.startsWith("data:text/html,")
        }
        onOpenWindow={() => {}}
        scrollEnabled={full}
        onError={() => sized(-1)}
        onMessage={(event) => {
          const value = event.nativeEvent.data
          if (
            !full &&
            value.startsWith("data:image/png;base64,") &&
            value.length < 1500000
          )
            return draw((now) => now && { ...now, snapshot: value })
          const h = Number(value)
          if (Number.isFinite(h)) sized(h > 0 ? h : -1)
        }}
      />
      {!size &&
        // Drawing it again for the other theme takes a while. The last one
        // stays until then.
        (picture ? (
          <View style={{ position: "absolute", left: 0, right: 0 }}>
            {picture}
          </View>
        ) : (
          <ActivityIndicator
            style={{ position: "absolute", alignSelf: "center", top: 40 }}
            color={c.focus}
          />
        ))}
    </View>
  )
}
export const Diagram = memo(function Diagram({ code, svg }: Drawing) {
  const [expanded, open] = useState(false)
  const close = () => open(false)
  const name = svg ? svgPictureAlt(code) : "Diagram"
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={"Expand " + name}
        onPress={() => open(true)}
      >
        <View pointerEvents="none">
          <Render key={code} code={code} svg={svg} />
        </View>
      </Pressable>
      {expanded && (
        <FullScreen close={close}>
          <ViewerTop title={name} close={close} />
          <Render code={code} svg={svg} full />
        </FullScreen>
      )}
    </>
  )
})
