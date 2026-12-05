# CryoStudio

CryoStudio is a 3D abdominal anatomy viewer and gastric cryoablation research prototype. Orange Whisky built it for [Sedivention](https://www.sedivention.com/) and Challenge 4 of the [MedTech & More Hackathon Magdeburg 2026](https://www.stimulate.ovgu.de/Hackathon.html).

[Pitch slides](presentation/OrangeWhisky_4_CryoStudio.html) · [Demo video (2:12)](presentation/cryostudio-demo.mp4)

Download both files to the same folder and open the HTML to play the video from slide 6.

## Run locally

Use Python 3.10+ and a browser with WebGL 2, such as Chrome or Edge.

```bash
git clone https://github.com/DarshanScripts/anatomy-viewer.git
cd anatomy-viewer/anatomy-viewer
python serve.py
```

Open [Abdominal CT 001](http://127.0.0.1:8080/#case=ct-001) to explore the bundled scan. Switch between axial, coronal and sagittal slices, inspect the organs near the stomach, then select **Simulate the balloon**. Deploy the virtual catheter and adjust balloon size, cooling time or extra cooling reach. The risk panel updates as you make changes.

## Voice and CT uploads

- **Voice.** Copy the root `.env.example` to `.env`, add your `OPENAI_API_KEY`, and restart the server. On a case or simulation page, hold **Talk** or **Space**, speak, and release. Try “Highlight the spleen in blue” or “Show the freeze after 180 seconds.” Microphone audio goes to OpenAI Realtime when you use voice.
- **CT uploads.** The app matches NIfTI files to its case library in the browser. To segment a new abdominal scan locally, install the packages in `anatomy-viewer/tools/requirements.txt` and [TotalSegmentator](https://github.com/wasserth/TotalSegmentator), then restart the server. The bundled scan works without segmentation dependencies.

## Model and team

The CT viewer shows structures segmented from the scan. The balloon simulation uses a shared anatomical atlas and an illustrative cold and pressure model. Use it for research demonstration. See [data, asset and library credits](anatomy-viewer/ATTRIBUTION.md).

**Orange Whisky** · [Darshan Shah](https://github.com/DarshanScripts) · [Aditya Ladawa](https://github.com/aditya-ladawa) · [Pratham Rathod](https://github.com/PrathamRathod14)
