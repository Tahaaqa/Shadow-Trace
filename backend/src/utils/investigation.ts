import { Edge, Entity, Event, Finding, Investigation, Scan } from "../models";

export const deleteInvestigationData = async (investigationId: string): Promise<void> => {
  await Promise.all([
    Entity.deleteMany({ investigationId }),
    Edge.deleteMany({ investigationId }),
    Finding.deleteMany({ investigationId }),
    Event.deleteMany({ investigationId }),
    Scan.deleteMany({ investigationId }),
  ]);
  await Investigation.deleteOne({ _id: investigationId });
};
