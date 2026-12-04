# Portfolio diagram sources

| Project | Cloud architecture | LangGraph worker |
| --- | --- | --- |
| Medical Report Interpreter | [Draw.io source](medical-report-interpreter/architecture.drawio) | [Original PNG](medical-report-interpreter/langgraph-worker.png) |
| AI Resume Analyzer | [Draw.io source](ai-resume-analyzer/architecture.drawio) | [Excalidraw source](ai-resume-analyzer/langgraph-worker.excalidraw) and [original PNG](ai-resume-analyzer/langgraph-worker.png) |

The Draw.io sources retain their headings. To refresh the website images, remove the title and subtitle from an export copy, export to PNG, and replace `assets/medical-report-architecture.png` or `assets/ai-resume-analyzer-architecture.png`. Update the image dimensions in `index.html` and the corresponding project page when they change.

The project pages display the original worker PNGs with a CSS crop that hides the title. The `--diagram-top-crop` value equals the number of pixels removed from the top divided by the original image width, expressed as a percentage. Update the crop and image dimensions if you replace a worker PNG.
