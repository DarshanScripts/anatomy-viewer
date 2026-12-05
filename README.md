# CryoStudio

CryoStudio is a browser-based 3D viewer for abdominal CT anatomy and a research prototype for gastric cryoablation. Team Orange Whisky developed it for Sedivention’s Challenge 4 at the [MedTech & More Hackathon Magdeburg 2026](https://www.stimulate.ovgu.de/Hackathon.html).

[Pitch slides](presentation/OrangeWhisky_4_CryoStudio.html) · [Demo video (2:12)](presentation/cryostudio-demo.mp4)

Save both files in the same folder and open the HTML to play the video from slide 6.

## Capabilities

- **CT viewer.** Explore segmented abdominal organs in 3D alongside axial, coronal and sagittal slices. Inspect distances from the stomach to nearby organs, stomach volume and body composition at L3 when available.
- **Balloon simulation.** Deploy a virtual catheter, switch between external, cutaway and inside views, and adjust balloon size, cooling time or extra cooling reach. The risk panel highlights nearby structures affected by simulated cooling and pressure.
- **Voice control.** Highlight an organ, change the view, adjust the simulation or ask about the current results using push-to-talk.

## Model and scope

The CT viewer shows anatomy segmented from the selected scan. The balloon simulation uses a shared anatomical atlas to estimate the effects of cooling and pressure. CryoStudio is intended for research and education.

## Run locally

Use Python 3.10+ and a browser with WebGL 2, such as Chrome or Edge.

```bash
git clone https://github.com/DarshanScripts/anatomy-viewer.git
cd anatomy-viewer/anatomy-viewer
python serve.py
```

Open [Abdominal CT 001](http://127.0.0.1:8080/#case=ct-001) for the bundled example. Select **Simulate the balloon** from the CT viewer to open the simulation.

- **Enable voice.** Copy the repository-root `.env.example` to `.env`, add your `OPENAI_API_KEY` and restart the server. On a case or simulation page, hold **Talk** or **Space**, speak, and release. Voice requests and the case details used to answer them go to OpenAI Realtime.
- **Process new scans.** CryoStudio accepts NIfTI files (`.nii` or `.nii.gz`). To segment scans outside the case library locally, install the packages in [tools/requirements.txt](anatomy-viewer/tools/requirements.txt) and [TotalSegmentator](https://github.com/wasserth/TotalSegmentator), then restart the server. The bundled scan is ready to open.

## Team and credits

**Orange Whisky** · [Darshan Shah](https://github.com/DarshanScripts) · [Aditya Ladawa](https://github.com/aditya-ladawa) · [Pratham Rathod](https://github.com/PrathamRathod14)

[Data, anatomical assets and software attribution](anatomy-viewer/ATTRIBUTION.md)
