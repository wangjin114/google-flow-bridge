# Third-Party Notices

Google Flow Bridge is released under the [MIT License](LICENSE). Optional local visible Gemini logo removal builds on the following open-source components, each retaining its original license:

| Component | Purpose | License |
| --- | --- | --- |
| `@pilio/gemini-watermark-remover` (pinned `1.0.48`) | Optional local visible Gemini logo removal engine | MIT |
| FDnCNN model (AllenK) and ONNX Runtime Web | Neural denoising weights and WASM runtime shipped inside `logo-engine/` | MIT |
| `mediabunny` | Browser MP4 container demux/mux bundled inside `video-app.js` | MPL-2.0 |
| `andrew-babo/gflow4ai` | Reference MIT design for SHA-256 engine pinning, acceptance rules, and MP4 container duration probing | MIT |

The full license and third-party notices for `@pilio/gemini-watermark-remover` and ONNX Runtime Web are also copied verbatim into the staged `logo-engine/` directory during every build (`LICENSE`, `onnxruntime/LICENSE`, `onnxruntime/ThirdPartyNotices.txt`).
