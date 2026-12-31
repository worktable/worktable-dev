import { memo, useMemo, useState } from "react"
import { ActivityIndicator, Image, Pressable, Text, View } from "react-native"
import { WebView } from "react-native-webview"
import { svgPictureAlt } from "../../../packages/types/src/markdown"
import { svgPicture } from "../../../packages/ui/src/lib/svg-picture"
import { getWorktableMermaidConfig } from "../../../packages/ui/src/theme/mermaid-config"
import { FullScreen, Top, layout, useColors } from "./ui"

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
interface Drawing {
  code: string
  /** An `svg` block, not Mermaid. */
  svg?: boolean
}
function Render({ code, svg, full = false }: Drawing & { full?: boolean }) {
  const c = useColors()
  const [snapshot, save] = useState<string>()
  const [size, setSize] = useState(0)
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
          `<img id="view" alt="" style="max-width:${picture.width}px;margin:auto"><script>`,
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
        "measured(el,()=>{",
        full ? "" : inlineSnapshot,
        "})}).catch(()=>report(-1))} catch{report(-1)}",
        "</script>",
      ].join(""),
    }
  }, [c, code, full, svg])
  if (!source || size < 0)
    return (
      <Text selectable style={[layout.detail, { color: c.reading }]}>
        {code}
      </Text>
    )
  if (snapshot && !full)
    return (
      <Image
        accessibilityIgnoresInvertColors
        source={{ uri: snapshot }}
        resizeMode="contain"
        style={{ width: "100%", height: Math.max(55, Math.min(420, size)) }}
      />
    )
  return (
    <View
      style={
        full
          ? layout.fill
          : { height: size ? Math.max(55, Math.min(420, size)) : 115 }
      }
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
        onError={() => setSize(-1)}
        onMessage={(event) => {
          const value = event.nativeEvent.data
          if (
            !full &&
            value.startsWith("data:image/png;base64,") &&
            value.length < 1500000
          )
            return save(value)
          const h = Number(value)
          if (Number.isFinite(h)) setSize(h > 0 ? h : -1)
        }}
      />
      {!size && (
        <ActivityIndicator
          style={{ position: "absolute", alignSelf: "center", top: 40 }}
          color={c.focus}
        />
      )}
    </View>
  )
}
export const Diagram = memo(function Diagram({ code, svg }: Drawing) {
  const c = useColors()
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
          <Render key={String(c.dark) + code} code={code} svg={svg} />
        </View>
      </Pressable>
      {expanded && (
        <FullScreen close={close}>
          <Top title={name} back={close} />
          <Render code={code} svg={svg} full />
        </FullScreen>
      )}
    </>
  )
})
