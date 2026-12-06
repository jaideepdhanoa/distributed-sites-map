import type { ScreeningUse } from "./screening";

export type AssessmentUse = "charging" | "service" | "parking";

export type UseCheck = {
  id: string;
  label: string;
  question: string;
  nextSource: string;
  fields: string[];
};

export const assessmentUses = {charging:"Charging",service:"Service depot",parking:"Parking"} as const;

export function assessmentUse(use: ScreeningUse): AssessmentUse {
  if (use === "charging" || use === "distributed") return "charging";
  if (use === "service") return "service";
  return "parking";
}

const circulation: UseCheck = {
  id:"vehicle-path", label:"Vehicle circulation", question:"Can vehicles enter, turn and leave while existing operations continue?",
  nextSource:"A measured vehicle path through the entrance, working area and exit",
  fields:["Vehicle circulation","Circulation plan","Turning radius","Swept path","Swept-path analysis","Vehicle path","Truck circulation"],
};

const parking: UseCheck = {id:"parking-fit",label:"Usable spaces",question:"How many spaces can the fleet use after aisles and other users are allowed for?",
      nextSource:"A striped parking plan or site count identifying the spaces allocated to the fleet",
      fields:["Parking Stall Qty","Parking Qty","Parking spaces","Available parking spaces","Parking capacity","Number of stalls","Parking Space","Available stalls","Parking stalls","Usable parking spaces","Allocated spaces"]};

const physicalChecks: UseCheck[] = [
  {id:"access",label:"Gates and entrances",question:"Which entrance can the fleet use and what limits its width or hours?",
    nextSource:"Measured gate clearance and written access terms for the proposed use",
    fields:["Gate width","Gate access","Entrance width","Site access","Ingress/egress","Access rights"]},
  circulation,
  {id:"loading-area",label:"Loading and active operations",question:"Which loading areas and working routes must stay clear?",
    nextSource:"A measured loading plan and operator confirmation of the hours and routes to preserve",
    fields:["Loading area","Loading dock","Loading hours","Truck routing","Loading circulation"]},
  parking,
];

const powerFields=["Power availability","Utility capacity letter","Existing service","Electrical service","Grid capacity"];
const chargingPower: UseCheck={id:"power",label:"Power for charging",question:"What supply and utility capacity are available for the charging load?",
  nextSource:"A utility confirmation for the offered premises and planned charging load",fields:powerFields};
const servicePower: UseCheck={id:"shop-power",label:"Power for service equipment",question:"Can the electrical service operate the proposed lifts, tools and shop equipment?",
  nextSource:"Equipment load schedule and an electrical inspection of the offered workshop",fields:powerFields};
const parkingPower: UseCheck={id:"lot-power",label:"Power for parking operations",question:"What power serves this lot’s lighting, gates and access controls?",
  nextSource:"Site inspection of lighting and gate supply for the proposed operating hours",fields:["Lot lighting","Gate power","Security lighting","Electrical service"]};

export const useChecks: Record<AssessmentUse, UseCheck[]> = {
  charging:[
    {id:"stall-fit",label:"Stall fit",question:"How many charging stalls fit, and which are conditional?",
      nextSource:"A measured layout showing aisles, equipment clearance and area rights",
      fields:["Charging Stall Qty","Charging Qty","Charger Count","Charging stalls","Usable stalls","Spare parking stalls","Layout assessment","Charging layout","Drawn charging stalls","Conditional charging stalls"]},
    {id:"charge-cost",label:"Cost per charge",question:"Which layout and operating assumptions support the price per charge?",
      nextSource:"A priced layout with site costs, power assumptions and retained income",
      fields:["Cost per charge","Base cost per charge","Modeled cost per charge","Modelled cost per charge","Cost per charging session"]},
    ...physicalChecks, chargingPower,
  ],
  service:[
    {id:"service-bays",label:"Service bays",question:"How many service bays fit the fleet and its working clearances?",
      nextSource:"A measured floor plan with bay dimensions and clearances",
      fields:["FD&R Stall Qty","FDR Stall Qty","Service Bays Qty","Service bays","Bay count","Service bay count","Service bay dimensions","Maintenance bays"]},
    {id:"service-lifts",label:"Lifts",question:"Which installed lifts can support the vehicles and planned work?",
      nextSource:"A lift inventory with ratings, clear height and inspection dates",
      fields:["Lifts","Service lifts","Lift count","Lift qty","Vehicle lifts","Lift capacity","Lift ratings"]},
    ...physicalChecks, servicePower,
  ],
  parking:[
    ...physicalChecks, parkingPower,
    {id:"parking-hours",label:"Access hours",question:"When can the fleet enter, park and leave?",
      nextSource:"Written gate hours including overnight, weekend and blackout restrictions",
      fields:["Shift access","Operating hours","Access hours","Hours of access","Hours of operation","24/7 access","Available hours","Parking hours","Gate hours","Blackout dates"]},
    {id:"lot-control",label:"Lot control",question:"Who can grant the fleet use of these spaces and access to them?",
      nextSource:"An allocation or agreement identifying the spaces, term and party controlling the lot",
      fields:["Lot control","Lot rights","Parking rights","Parking allowed?","Exclusive parking","Parking allocation","Parking agreement","Control of lot","Rights to parking"]},
  ],
};
