// Test-only datasets (moved out of src/sample-data.js so they no longer ship in
// dist/nodal.html). Bundled examples stay in src/sample-data.js.

// Kitchen Staples (undirected) starter example (30 items — fills the <=30 editable table)
export const STARTER_DATASET_NAME = "Kitchen Staples.csv";
export const STARTER_DATASET_CSV = [
  "How often do these pair together?,Espresso,Milk,Oats,Honey,Yogurt,Berries,Flour,Butter,Eggs,Sugar,Cinnamon,Vanilla,Olive Oil,Garlic,Tomatoes,Basil,Pasta,Parmesan,Sourdough,Onion,Salt,Black Pepper,Potatoes,Rosemary,Lemon,Ginger,Soy Sauce,Rice,Sesame Oil,Scallions",
  "Espresso,1,0.9,0.2,0.25,0,0,0,0,0,0.55,0.35,0.45,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0",
  "Milk,0.9,1,0.85,0.5,0.65,0,0.6,0.7,0.65,0.5,0,0.55,0,0,0,0,0,0,0,0,0,0,0.35,0,0,0,0,0,0,0",
  "Oats,0.2,0.85,1,0.85,0.8,0.85,0,0.4,0,0.45,0.75,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0",
  "Honey,0.25,0.5,0.85,1,0.9,0.7,0,0.45,0,0,0.6,0,0,0,0,0,0,0,0.45,0,0,0,0,0,0.75,0.65,0.4,0,0,0",
  "Yogurt,0,0.65,0.8,0.9,1,0.92,0,0,0,0,0,0.45,0,0,0,0,0,0,0,0,0,0,0,0,0.4,0,0,0,0,0",
  "Berries,0,0,0.85,0.7,0.92,1,0.35,0,0,0.65,0,0.5,0,0,0,0,0,0,0,0,0,0,0,0,0.55,0,0,0,0,0",
  "Flour,0,0.6,0,0,0,0.35,1,0.92,0.9,0.88,0.55,0.6,0,0,0,0,0.55,0,0.75,0,0.6,0,0,0,0,0,0,0,0,0",
  "Butter,0,0.7,0.4,0.45,0,0,0.92,1,0.85,0.88,0.55,0.65,0,0.65,0,0,0.65,0.55,0.9,0,0.75,0,0.85,0.45,0.5,0,0,0,0,0",
  "Eggs,0,0.65,0,0,0,0,0.9,0.85,1,0.82,0,0.65,0,0,0,0,0.6,0.45,0.65,0,0.6,0.55,0,0,0,0,0,0.45,0,0.45",
  "Sugar,0.55,0.5,0.45,0,0,0.65,0.88,0.88,0.82,1,0.88,0.85,0,0,0,0,0,0,0,0,0,0,0,0,0.55,0,0,0,0,0",
  "Cinnamon,0.35,0,0.75,0.6,0,0,0.55,0.55,0,0.88,1,0.8,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0",
  "Vanilla,0.45,0.55,0,0,0.45,0.5,0.6,0.65,0.65,0.85,0.8,1,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0",
  "Olive Oil,0,0,0,0,0,0,0,0,0,0,0,0,1,0.95,0.88,0.82,0.8,0.65,0.75,0.8,0.82,0.75,0.72,0.85,0.82,0,0,0,0,0",
  "Garlic,0,0,0,0,0,0,0,0.65,0,0,0,0,0.95,1,0.88,0.72,0.82,0.7,0.6,0.92,0.72,0.68,0.7,0.78,0.6,0.82,0.78,0,0.7,0.75",
  "Tomatoes,0,0,0,0,0,0,0,0,0,0,0,0,0.88,0.88,1,0.95,0.92,0.8,0.55,0.8,0.72,0.6,0,0,0,0,0,0,0,0",
  "Basil,0,0,0,0,0,0,0,0,0,0,0,0,0.82,0.72,0.95,1,0.85,0.78,0,0,0,0,0,0,0.4,0,0,0,0,0",
  "Pasta,0,0,0,0,0,0,0.55,0.65,0.6,0,0,0,0.8,0.82,0.92,0.85,1,0.94,0,0,0.65,0.7,0,0,0,0,0,0,0,0",
  "Parmesan,0,0,0,0,0,0,0,0.55,0.45,0,0,0,0.65,0.7,0.8,0.78,0.94,1,0.35,0,0,0.78,0.4,0,0,0,0,0,0,0",
  "Sourdough,0,0,0,0.45,0,0,0.75,0.9,0.65,0,0,0,0.75,0.6,0.55,0,0,0.35,1,0,0.65,0,0,0.62,0,0,0,0,0,0",
  "Onion,0,0,0,0,0,0,0,0,0,0,0,0,0.8,0.92,0.8,0,0,0,0,1,0.7,0.65,0.78,0.55,0,0.6,0.5,0.45,0,0.65",
  "Salt,0,0,0,0,0,0,0.6,0.75,0.6,0,0,0,0.82,0.72,0.72,0,0.65,0,0.65,0.7,1,0.95,0.85,0.65,0.6,0,0,0.45,0,0",
  "Black Pepper,0,0,0,0,0,0,0,0,0.55,0,0,0,0.75,0.68,0.6,0,0.7,0.78,0,0.65,0.95,1,0.8,0.55,0.5,0,0,0,0,0",
  "Potatoes,0,0.35,0,0,0,0,0,0.85,0,0,0,0,0.72,0.7,0,0,0,0.4,0,0.78,0.85,0.8,1,0.88,0,0,0,0,0,0",
  "Rosemary,0,0,0,0,0,0,0,0.45,0,0,0,0,0.85,0.78,0,0,0,0,0.62,0.55,0.65,0.55,0.88,1,0.5,0,0,0,0,0",
  "Lemon,0,0,0,0.75,0.4,0.55,0,0.5,0,0.55,0,0,0.82,0.6,0,0.4,0,0,0,0,0.6,0.5,0,0.5,1,0.72,0,0,0,0",
  "Ginger,0,0,0,0.65,0,0,0,0,0,0,0,0,0,0.82,0,0,0,0,0,0.6,0,0,0,0,0.72,1,0.88,0.65,0.82,0.86",
  "Soy Sauce,0,0,0,0.4,0,0,0,0,0,0,0,0,0,0.78,0,0,0,0,0,0.5,0,0,0,0,0,0.88,1,0.9,0.92,0.88",
  "Rice,0,0,0,0,0,0,0,0,0.45,0,0,0,0,0,0,0,0,0,0,0.45,0.45,0,0,0,0,0.65,0.9,1,0.78,0.82",
  "Sesame Oil,0,0,0,0,0,0,0,0,0,0,0,0,0,0.7,0,0,0,0,0,0,0,0,0,0,0,0.82,0.92,0.78,1,0.9",
  "Scallions,0,0,0,0,0,0,0,0,0.45,0,0,0,0,0.75,0,0,0,0,0,0.65,0,0,0,0,0,0.86,0.88,0.82,0.9,1",
].join("\n") + "\n";

// Clean blank CSV template showing the exact symmetric 0-1 table shape for Excel/Sheets
export const BLANK_TEMPLATE_CSV = [
  "How closely related are these items?,Item A,Item B,Item C,Item D",
  "Item A,1,0.8,0.2,0",
  "Item B,0.8,1,0.5,0",
  "Item C,0.2,0.5,1,0.7",
  "Item D,0,0,0.7,1",
].join("\n") + "\n";

// 12-item mixed directional, non-directional, and labeled example for UI experimentation
export const DIRECTED_SAMPLE_NAME = "Product Studio.csv";
export const DIRECTED_SAMPLE_CSV = [
  "From,To,Score,Label",
  "Product Strategy,User Research,0.85,frames inquiry scope",
  "User Research,Design Brief,0.95,defines core user needs",
  "Design Brief,Concept Sketch,0.9,guides early exploration",
  "Concept Sketch,Prototype,0.8,rapid visual iteration",
  "Prototype,Concept Sketch,0.8,rapid visual iteration",
  "Prototype,Usability Test,0.95,validates interaction flow",
  "Usability Test,Prototype,0.45,surfaces friction points",
  "Usability Test,Design Brief,0.4,refines assumptions",
  "Design System,Prototype,0.75,supplies UI tokens",
  "Design System,Engineering,0.9,shared component spec",
  "Engineering,Design System,0.9,shared component spec",
  "Prototype,Engineering,0.85,specifies target behavior",
  "Engineering,QA Review,0.9,delivers release build",
  "QA Review,Engineering,0.5,reports blocking defects",
  "QA Review,Launch,0.85,clears ship gate",
  "Launch,Analytics,0.9,generates usage telemetry",
  "Launch,Support,0.7,triggers customer questions",
  "Analytics,Product Strategy,0.8,informs next roadmap cycle",
  "Support,User Research,0.6,flags recurring pain points",
  "Support,Engineering,0.45,escalates live bugs",
  "Product Strategy,Design Brief,0.7,",
  "Design Brief,Product Strategy,0.7,",
  "Analytics,Usability Test,0.35,",
].join("\n") + "\n";
