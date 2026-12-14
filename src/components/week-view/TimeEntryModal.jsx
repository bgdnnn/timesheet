// src/components/week-view/TimeEntryModal.jsx
import React, { useState, useEffect } from "react";
import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Calendar as CalendarIcon, X, Trash2, Bed } from "lucide-react";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TimeEntry } from "@/api/entities";
import { format } from "date-fns";

// Saturday/Sunday entries default to a 12 h shift; weekdays use the project's default hours.
// The "N/A" and "Home" projects (day not worked) always use their own default (0 h), weekends included.
// Names are compared without emoji/symbols, so "Home 😭" counts as "home".
const WEEKEND_DEFAULT_HOURS = 12;
const NO_WORK_PROJECTS = ["n/a", "home"];
const isWeekend = (d) => d instanceof Date && (d.getDay() === 0 || d.getDay() === 6);
const isNoWorkProject = (project) =>
  NO_WORK_PROJECTS.includes((project?.name || "").toLowerCase().replace(/[^a-z0-9/]/g, ""));
const defaultHoursFor = (project, d) =>
  isWeekend(d) && !isNoWorkProject(project)
    ? WEEKEND_DEFAULT_HOURS
    : (project?.default_hours_worked || 0);

const ModalOverlay = ({ children, onClose }) => (
  <motion.div
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    exit={{ opacity: 0 }}
    className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50"
    onClick={onClose}
  >
    {children}
  </motion.div>
);

const ModalContent = ({ children, onClose, className = "" }) => (
  <motion.div
    initial={{ scale: 0.9, opacity: 0 }}
    animate={{ scale: 1, opacity: 1 }}
    exit={{ scale: 0.9, opacity: 0 }}
    transition={{ type: "spring", stiffness: 300, damping: 30 }}
    className={`relative bg-gray-800/50 backdrop-blur-2xl border border-white/20 text-white rounded-2xl shadow-2xl p-8 w-full ${className}`}
    onClick={(e) => e.stopPropagation()}
  >
    <Button
      variant="ghost"
      size="icon"
      onClick={onClose}
      className="absolute top-4 right-4 text-gray-400 hover:text-white hover:bg-white/10 rounded-full"
    >
      <X className="h-5 w-5" />
    </Button>
    {children}
  </motion.div>
);

export default function TimeEntryModal({
  isOpen,
  onClose,
  projects,
  hotels,
  selectedDate,
  onSave,
  entry,
  onDelete,
  allEntries,
}) {
  const [date, setDate] = useState(selectedDate);
  const [projectId, setProjectId] = useState(entry?.project_id || "");
  const [hotelId, setHotelId] = useState(entry?.hotel_id || "none");
  const [hoursWorked, setHoursWorked] = useState(entry?.hours_worked || 0);
  const [travelTime, setTravelTime] = useState(entry?.travel_time || 0);
  const [isSaving, setIsSaving] = useState(false);
  const [sortedProjects, setSortedProjects] = useState([]);
  const [error, setError] = useState("");

  useEffect(() => {
    setError("");
    if (entry) {
      setDate(new Date(entry.date));
      setProjectId(entry.project_id);
      setHotelId(entry.hotel_id || "none");
      setHoursWorked(entry.hours_worked);
      setTravelTime(entry.travel_time);
    } else {
      setDate(selectedDate);
      setProjectId("");
      setHotelId("none");
      setHoursWorked(0);
      setTravelTime(0);
    }
  }, [entry, selectedDate]);

  useEffect(() => {
    if (!projects || projects.length === 0) {
      setSortedProjects([]);
      return;
    }
    if (!allEntries || allEntries.length === 0) {
      setSortedProjects([...projects].sort((a, b) => a.name.localeCompare(b.name)));
      return;
    }
    const lastUsedMap = new Map();
    const sortedEntries = [...allEntries].sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
    );
    for (const e of sortedEntries) {
      if (!lastUsedMap.has(e.project_id)) {
        lastUsedMap.set(e.project_id, new Date(e.date).getTime());
      }
    }
    const sorted = [...projects].sort((a, b) => {
      const A = lastUsedMap.get(a.id);
      const B = lastUsedMap.get(b.id);
      if (A && B) return B - A;
      if (A) return -1;
      if (B) return 1;
      return a.name.localeCompare(b.name);
    });
    setSortedProjects(sorted);
  }, [projects, allEntries]);

  const handleProjectChange = (id) => {
    setProjectId(id);
    setError("");
    const p = projects.find((x) => String(x.id) === String(id));
    if (p) {
      setHoursWorked(defaultHoursFor(p, date));
      setTravelTime(p.default_travel_time || 0);
    }
  };

  const handleDateChange = (newDate) => {
    if (!newDate) return; // clicking the selected day again deselects it; keep the current date
    // New entry: if the hours are still the automatic default, follow the new day (weekday <-> weekend).
    if (!entry) {
      const p = projects.find((x) => String(x.id) === String(projectId));
      if (p && parseFloat(hoursWorked) === defaultHoursFor(p, date)) {
        setHoursWorked(defaultHoursFor(p, newDate));
      }
    }
    setDate(newDate);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setIsSaving(true);
    const p = projects.find((x) => String(x.id) === String(projectId));
    if (!p) {
      setError("Please select a project.");
      setIsSaving(false);
      return;
    }
    const selectedHotel = hotelId !== "none" ? hotels.find((h) => String(h.id) === String(hotelId)) : null;
    const finalHotelId = hotelId === "none" ? null : hotelId;

    const entryData = {
      date: format(date, "yyyy-MM-dd"),
      project_id: projectId,
      project_name: p.name, // ensure name is stored
      hours_worked: parseFloat(hoursWorked) || 0,
      travel_time: parseFloat(travelTime) || 0,
      hotel_id: parseFloat(travelTime) > 0 ? finalHotelId : null,
      hotel_name: parseFloat(travelTime) > 0 ? (selectedHotel?.name || null) : null,
    };

    try {
      if (entry) {
        await TimeEntry.update(entry.id, entryData);
      } else {
        await TimeEntry.create(entryData);
      }
      onSave && onSave(date);
    } catch (err) {
      console.error("Failed to save entry:", err);
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!entry || !onDelete) return;
    if (window.confirm("Are you sure you want to delete this time entry?")) {
      try {
        await onDelete(entry.id, entry.date);
      } catch (err) {
        console.error("Failed to delete entry:", err);
      }
    }
  };

  if (!isOpen) return null;

  return (
    <ModalOverlay onClose={onClose}>
      <ModalContent onClose={onClose} className="mx-4 max-w-sm sm:max-w-md">
        <h2 className="text-xl md:text-2xl font-bold mb-4 md:mb-6 pr-8">
          {entry ? "Edit" : "Add"} Time Entry
        </h2>
        <form onSubmit={handleSubmit} className="space-y-4 md:space-y-6">
          <div>
            <Label className="text-sm md:text-base">Date</Label>
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline" className="w-full justify-start font-normal mt-2 bg-white/10 border-white/20 hover:bg-white/20 text-sm md:text-base h-9 md:h-10">
                  <CalendarIcon className="mr-2 h-4 w-4" />
                  {date ? format(date, "PPP") : <span>Pick a date</span>}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0 bg-gray-800/80 backdrop-blur-lg border-white/20 text-white" align="start">
                <Calendar mode="single" selected={date} onSelect={handleDateChange} initialFocus />
              </PopoverContent>
            </Popover>
          </div>

          <div>
            <Label className="text-sm md:text-base">Project</Label>
            <Select value={String(projectId)} onValueChange={handleProjectChange}>
              <SelectTrigger className="mt-2 bg-white/10 border-white/20 text-sm md:text-base h-9 md:h-10">
                <SelectValue placeholder="Select a project" />
              </SelectTrigger>
              <SelectContent className="bg-gray-800/80 backdrop-blur-lg border-white/20 text-white">
                {sortedProjects
                  .filter((p) => !p.archived || String(p.id) === String(projectId))
                  .map((p) => (
                    <SelectItem key={p.id} value={String(p.id)} className="text-sm md:text-base">
                      {p.name} {p.archived && <span className="text-xs text-gray-400 opacity-70 ml-1">(Archived)</span>}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            {error && <p className="text-xs text-red-400 mt-1">{error}</p>}
          </div>

          <div className="grid grid-cols-2 gap-3 md:gap-4">
            <div>
              <Label className="text-sm md:text-base">Hours Worked</Label>
              <Input
                type="number"
                step="0.25"
                value={hoursWorked}
                onChange={(e) => setHoursWorked(e.target.value)}
                className="mt-2 bg-white/10 border-white/20 text-sm md:text-base h-9 md:h-10"
              />
            </div>
            <div>
              <Label className="text-sm md:text-base">Travel Time (h)</Label>
              <Input
                type="number"
                step="0.25"
                value={travelTime}
                onChange={(e) => setTravelTime(e.target.value)}
                className="mt-2 bg-white/10 border-white/20 text-sm md:text-base h-9 md:h-10"
              />
            </div>
          </div>

          {parseFloat(travelTime) > 0 && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden"
            >
              <Label className="text-sm md:text-base flex items-center">
                <Bed className="mr-2 h-4 w-4" />
                Hotel
              </Label>
              <Select value={String(hotelId)} onValueChange={setHotelId}>
                <SelectTrigger className="mt-2 bg-white/10 border-white/20 text-sm md:text-base h-9 md:h-10">
                  <SelectValue placeholder="Select a hotel (optional)" />
                </SelectTrigger>
                <SelectContent className="bg-gray-800/80 backdrop-blur-lg border-white/20 text-white">
                  <SelectItem value="none" className="text-sm md:text-base">
                    N/A
                  </SelectItem>
                  {hotels.map((h) => (
                    <SelectItem key={h.id} value={String(h.id)} className="text-sm md:text-base">
                      {h.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </motion.div>
          )}

          <div className="flex justify-end items-center pt-4 gap-4">
            {entry && onDelete && (
              <Button
                type="button"
                variant="ghost"
                onClick={handleDelete}
                className="text-red-400 hover:bg-red-500/20 hover:text-red-300 mr-auto rounded-lg"
              >
                <Trash2 className="mr-2 h-4 w-4" />
                Delete
              </Button>
            )}
            <Button
              type="submit"
              disabled={isSaving}
              className="bg-sky-500 hover:bg-sky-600 text-black font-bold rounded-lg px-4 md:px-6 py-2 transition-all text-sm md:text-base"
            >
              {isSaving ? "Saving..." : entry ? "Update Entry" : "Add Entry"}
            </Button>
          </div>
        </form>
      </ModalContent>
    </ModalOverlay>
  );
}
