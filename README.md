# CryoStudio

CryoStudio is a browser-based research prototype for gastric balloon cryoablation. Use an abdominal CT to measure how close the liver, spleen, and other organs lie to the stomach. Then deploy a virtual balloon on a reference atlas to explore how its size and cooling time affect nearby structures.

[Demo video · 2 min 12 sec](presentation/cryostudio-demo.mp4) · [Pitch slides (HTML)](presentation/OrangeWhisky_4_CryoStudio.html) · [Run locally](#run-locally)

![CryoStudio home screen with the CT upload control, the stomach highlighted in the body, and a catheter entering the upper stomach.](docs/screenshots/home.png)

## Explore the CT anatomy

The bundled case contains 112 CT slices and 21 segmented structures. Switch between coronal, axial, and sagittal slices while rotating the 3D organs. Select the spleen in the sidebar to see where it lies. In this segmentation, its closest surface is 2.0 mm from the stomach wall.

| CT slice and 3D organs | Spleen selected |
| --- | --- |
| ![Coronal CT slice behind the segmented abdominal organs, with stomach-to-organ distances in the sidebar.](docs/screenshots/ct-case.png) | ![The viewer focuses on the spleen and highlights its 2.0 mm distance in the organ list.](docs/screenshots/spleen-focus.png) |

## Simulate balloon cooling and pressure

From the case, select **Simulate the balloon**, choose **Cutaway**, and select **Deploy balloon**. Increase **Balloon size** to see how far the model displaces the stomach wall. Select **Start cooling** or move the **Time** slider to see which structures enter the cooling zone. Hover over a colored marker for that structure’s temperature, pressure, and distance from the balloon.

![Cutaway of a deployed balloon in the stomach, with cooling controls on the left and modeled effects on nearby organs on the right.](docs/screenshots/balloon-cutaway.png)

At 180 seconds in the example above, the model places the liver 4.4 mm from the balloon equator. That distance belongs to the atlas. The CT viewer measures from the stomach wall in the selected scan. Cooling and pressure estimates are illustrative and have no clinical validation.

Select **Inside**, then **Cardia**, to see the deployed balloon and the surrounding stomach wall from within the atlas.

![Inside view from the cardia at 180 seconds, showing the catheter entering the blue balloon and folds of the stomach wall around it.](docs/screenshots/balloon-inside.png)

*Atlas renders use BodyParts3D, © The Database Center for Life Science, under [CC BY-SA 2.1 Japan](https://creativecommons.org/licenses/by-sa/2.1/jp/deed.en).*

## Run locally

The bundled case needs Python 3.10 or later and a WebGL 2 browser such as Chrome or Edge. It runs without an API key or additional Python packages.

```bash
git clone https://github.com/DarshanScripts/anatomy-viewer.git
cd anatomy-viewer/anatomy-viewer
python serve.py
```

Open [Abdominal CT 001](http://127.0.0.1:8080/#case=ct-001) to start with the segmented case. To try the upload workflow, open the [home screen](http://127.0.0.1:8080/) and choose the [bundled NIfTI scan](anatomy-viewer/assets/ct/abdominal-ct-001.nii.gz).

### Voice control

Copy [`.env.example`](.env.example) to `.env` in the repository root, set `OPENAI_API_KEY`, and restart the server. Allow microphone access. In the CT viewer, hold **Talk** or the space bar, say “Highlight the spleen,” then release. In the simulation, try “Which organ is closest to the balloon?” OpenAI Realtime receives the voice audio and the case details needed to answer. Scan files stay on the local server.

### Process another scan

For a new abdominal NIfTI file (`.nii` or `.nii.gz`), install the [scan-processing dependencies](anatomy-viewer/tools/requirements.txt) and [TotalSegmentator](https://github.com/wasserth/TotalSegmentator) in the server’s Python environment. Restart the server and select **Upload CT scan**. TotalSegmentator labels the organs locally. The viewer displays the resulting organ surfaces alongside the CT slices.
