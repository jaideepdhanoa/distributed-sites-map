import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireUser, isSession } from "@/lib/guard";
import Tracker from "./Tracker";
import "./tracker.css";

export const metadata:Metadata = { title:"Site Acquisition Tracker" };
export default async function TrackerPage(){
  if(!isSession(await requireUser())) redirect("/login?return=tracker");
  return <Tracker/>;
}
