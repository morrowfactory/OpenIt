import { describe, expect, it } from "vitest";
import { splitAssembly } from "../client/src/lib/stepAssembly";

const assembly = `ISO-10303-21;
HEADER;
ENDSEC;
DATA;
#1=SHAPE_DEFINITION_REPRESENTATION(#4,#7);
#2=SHAPE_DEFINITION_REPRESENTATION(#5,#8);
#3=SHAPE_DEFINITION_REPRESENTATION(#6,#9);
#4=PRODUCT_DEFINITION_SHAPE('','',#10);
#5=PRODUCT_DEFINITION_SHAPE('','',#11);
#6=PRODUCT_DEFINITION_SHAPE('','',#12);
#7=SHAPE_REPRESENTATION('',(#13),#14);
#8=ADVANCED_BREP_SHAPE_REPRESENTATION('A''s #201; bolt',(#13,#15),#14);
#9=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#13,#16),#14);
#10=PRODUCT_DEFINITION();
#11=PRODUCT_DEFINITION();
#12=PRODUCT_DEFINITION();
#13=AXIS2_PLACEMENT_3D();
#14=REPRESENTATION_CONTEXT();
#15=MANIFOLD_SOLID_BREP('',#20);
#16=MANIFOLD_SOLID_BREP('',#21);
#17=NEXT_ASSEMBLY_USAGE_OCCURRENCE('a','','',#10,#11,$);
#18=NEXT_ASSEMBLY_USAGE_OCCURRENCE('b','','',#10,#11,$);
#19=NEXT_ASSEMBLY_USAGE_OCCURRENCE('c','','',#10,#12,$);
#20=CLOSED_SHELL();
#21=CLOSED_SHELL();
#22=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#17,#23);
#23=PRODUCT_DEFINITION_SHAPE('','',#17);
#24=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#19,#25);
#25=PRODUCT_DEFINITION_SHAPE('','',#19);
ENDSEC;
END-ISO-10303-21;`;

const encode = (source: string) => new TextEncoder().encode(source);
describe("STEP assembly preview", () => {
  it("counts repeated parts and isolates geometry without dropping placement references", () => {
    const batches = splitAssembly(encode(assembly), 1)!;
    expect(batches.map(batch => batch.expected)).toEqual([2, 1]);
    const first = new TextDecoder().decode(batches[0].read());
    expect(first).toContain("#20=CLOSED_SHELL");
    expect(first).toContain("#22=CONTEXT_DEPENDENT");
    expect(first).not.toContain("#9=");
    expect(first).not.toContain("#24=");
    expect(first).not.toContain("#21=CLOSED_SHELL");
    expect(new TextDecoder().decode(batches[1].read())).toContain("#21=CLOSED_SHELL");
  });

  it("keeps the original reader for single batches, unsupported or truncated files", () => {
    expect(splitAssembly(encode(assembly))).toBeUndefined();
    expect(splitAssembly(encode("\uFEFF" + assembly), 1)).toBeUndefined();
    expect(splitAssembly(encode(assembly.replace("bolt", "螺栓")), 1)).toBeUndefined();
    expect(splitAssembly(encode(assembly.replace("MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS")), 1)).toBeUndefined();
    expect(splitAssembly(encode(assembly.slice(0, -10)), 1)).toBeUndefined();
  });
});
