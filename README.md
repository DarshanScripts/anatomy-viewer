# CryoStudio

CryoStudio is a browser-based research tool for exploring the anatomy around the stomach and simulating gastric balloon cryoablation. The CT viewer shows organs segmented from a scan. The simulation uses a separate anatomical atlas to illustrate how balloon size and cooling time affect nearby structures.

[Demo video (2 min 12 sec)](presentation/cryostudio-demo.mp4) · [Presentation (HTML)](presentation/OrangeWhisky_4_CryoStudio.html)

![Axial, coronal, and sagittal slices from the bundled abdominal CT, with the stomach outlined in blue.](anatomy-viewer/assets/cases/ct-001/preview.png)

## Run the sample case

Use Python 3.10 or later and a browser with WebGL 2 support. The bundled case runs without an API key or additional Python packages.

```bash
git clone https://github.com/DarshanScripts/anatomy-viewer.git
cd anatomy-viewer/anatomy-viewer
python serve.py
```

1. Open [Abdominal CT 001](http://127.0.0.1:8080/#case=ct-001). Inspect the segmented organs in 3D and compare their distances from the stomach.
2. Select **Simulate the balloon** and deploy the virtual catheter. Adjust the balloon size or cooling time and watch the risk panel update its estimates of cooling and pressure.

## Voice control

Copy [`.env.example`](.env.example) to `.env` in the repository root, set `OPENAI_API_KEY`, and restart the server. Hold **Talk** or the space bar and say “Show the liver.” Release to send the request. Voice audio and the case details used to answer it go to OpenAI Realtime.

## Load another CT scan

To segment a new NIfTI scan (`.nii` or `.nii.gz`), install the [scan-processing dependencies](anatomy-viewer/tools/requirements.txt) and [TotalSegmentator](https://github.com/wasserth/TotalSegmentator) in the Python environment that runs the server. Restart the server, then upload the scan in the viewer.
