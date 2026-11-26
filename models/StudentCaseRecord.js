const mongoose = require('mongoose');

const labEntrySchema = new mongoose.Schema(
  {
    testId: { type: String, default: '' },
    panel: { type: String, default: '' },
    testName: { type: String, required: true },
    shortName: { type: String, default: '' },
    value: { type: String, required: true },
    unit: { type: String, default: '' },
    flag: { type: String, default: 'NORMAL' }, // NORMAL, LOW, HIGH, CRITICAL, ABNORMAL, PENDING, NOTE
    flagLabel: { type: String, default: 'Normal' },
    rangeUsed: { type: String, default: '' },
    reportRangeOverride: { type: String, default: '' },
    kind: { type: String, default: 'Reference range' },
    measuredDayOrDate: { type: String, default: 'Day 1' },
    note: { type: String, default: '' }
  },
  { _id: false }
);

const medicineOrderSchema = new mongoose.Schema(
  {
    drugId: { type: String, default: '' },
    isCombo: { type: Boolean, default: false },
    drugName: { type: String, required: true },
    components: [String],
    brandName: { type: String, default: '' },
    category: { type: String, default: '' },
    dose: { type: String, default: '' },
    route: { type: String, default: 'PO' },
    frequency: { type: String, default: 'OD' },
    startDay: { type: String, default: 'Day 1' },
    stopDay: { type: String, default: 'Ongoing' },
    indication: { type: String, default: '' },
    highAlert: { type: Boolean, default: false },
    narrowTherapeuticIndex: { type: Boolean, default: false },
    whoAwareGroup: { type: String, default: '' },
    status: { type: String, default: 'ACTIVE' }
  },
  { _id: false }
);

const followUpEntrySchema = new mongoose.Schema(
  {
    dayOrVisitLabel: { type: String, default: 'Day 1' },
    date: { type: String, default: '' },
    soapNote: { type: String, default: '' },
    vitalsSummary: { type: String, default: '' },
    labHighlights: { type: String, default: '' },
    medicationChanges: { type: String, default: '' }
  },
  { _id: false }
);

const interventionEntrySchema = new mongoose.Schema(
  {
    problemFound: { type: String, default: '' },
    drpCategory: { type: String, default: 'Drug Interaction' },
    drugsInvolved: { type: String, default: '' },
    severity: { type: String, default: 'Moderate' }, // Minor | Moderate | Major | Life-threatening
    actionTaken: { type: String, default: '' },
    response: { type: String, default: 'Accepted' }, // Accepted | Partially Accepted | Rejected | Pending
    evidence: { type: String, default: '' }
  },
  { _id: false }
);

const reviewRoundSchema = new mongoose.Schema(
  {
    round: { type: Number, default: 1 },
    reviewerId: { type: String, default: '' },
    reviewerName: { type: String, default: '' },
    reviewerRole: { type: String, default: 'TEACHER' },
    decision: {
      type: String,
      enum: ['SUBMITTED', 'UNDER_REVIEW', 'RETURNED', 'APPROVED'],
      default: 'UNDER_REVIEW'
    },
    reasons: [String],
    comment: { type: String, default: '' },
    studentReply: { type: String, default: '' },
    repliedAt: Date,
    createdAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

const studentCaseRecordSchema = new mongoose.Schema(
  {
    recordId: {
      type: String,
      required: true,
      unique: true
    },
    caseCode: {
      type: String,
      required: true,
      unique: true
    },
    collegeId: { type: String, default: 'col-manipal' },
    studentId: { type: String, required: true },
    studentName: { type: String, default: 'Pharm.D Student' },
    studentEmail: { type: String, default: '' },
    caseType: {
      type: String,
      enum: ['INPATIENT', 'OUTPATIENT'],
      default: 'INPATIENT'
    },
    status: {
      type: String,
      enum: ['DRAFT', 'SAVED', 'SUBMITTED', 'UNDER_REVIEW', 'RETURNED', 'APPROVED'],
      default: 'DRAFT'
    },

    // Tab 1: Basic Information (3 sub-steps)
    basicInfo: {
      patientName: { type: String, default: '' }, // Masked on summary cards & excluded from exports
      ipOrOpNumber: { type: String, default: '' }, // Masked on summary cards & excluded from exports
      wardOrClinic: { type: String, default: 'General Medicine' },
      bedNumber: { type: String, default: '' },
      staffInCharge: { type: String, default: '' },
      admissionOrVisitDate: { type: String, default: '' },
      dischargeOrNextVisitDate: { type: String, default: '' },
      age: { type: Number, default: 45 },
      ageUnit: { type: String, default: 'years' },
      sex: { type: String, default: 'M' },
      pregnancyTrimester: { type: String, default: '' },
      weightKg: { type: String, default: '' },
      heightCm: { type: String, default: '' },
      allergies: [String],
      vitals: {
        bp: { type: String, default: '' },
        hr: { type: String, default: '' },
        rr: { type: String, default: '' },
        temp: { type: String, default: '' },
        spo2: { type: String, default: '' },
        rbs: { type: String, default: '' }
      }
    },

    // Tab 2: Medical History
    medicalHistory: {
      chiefComplaint: { type: String, default: '' },
      historyOfPresentIllness: { type: String, default: '' },
      pastMedicalHistory: [String],
      habits: {
        smoking: { type: String, default: 'Non-smoker' },
        alcohol: { type: String, default: 'None' },
        diet: { type: String, default: 'Mixed' },
        other: { type: String, default: '' }
      },
      familyHistory: { type: String, default: '' },
      previousMedicines: [String]
    },

    // Tab 3: Diagnosis (from checked Bedside Guide condition list)
    diagnosis: {
      provisional: [String],
      final: [String],
      guideRefs: [String],
      oneLineSummary: { type: String, default: '' }
    },

    // Tab 4: Labs (auto-flagged with saved range)
    labs: [labEntrySchema],

    // Tab 5: Medicines
    medicines: [medicineOrderSchema],

    // Tab 6: Follow-up
    followUp: [followUpEntrySchema],

    // Tab 7: Pharmacist Interventions (+ Naranjo ADR optional)
    interventions: [interventionEntrySchema],
    adrReport: {
      suspectedDrug: { type: String, default: '' },
      reactionDescription: { type: String, default: '' },
      naranjoScore: { type: Number, default: 0 },
      causalityCategory: { type: String, default: '' }
    },

    // Tab 8: Patient Counselling
    counselling: {
      topicsCovered: [String],
      method: { type: String, default: 'Verbal + Teach-back' },
      understandingCheck: { type: String, default: 'Good understanding' },
      barriers: { type: String, default: 'None identified' },
      followUpPlan: { type: String, default: '' },
      notes: { type: String, default: '' }
    },

    // Tab 9: Teacher Signature & Multi-Round Review
    noIdentifiersConfirmed: { type: Boolean, default: false },
    assignedReviewerName: { type: String, default: '' },
    assignedReviewerRole: { type: String, default: 'TEACHER' },
    submittedAt: Date,
    approvedAt: Date,
    approvedByName: { type: String, default: '' },
    teacherSignature: { type: String, default: '' },
    departmentHeadRemarks: { type: String, default: '' },
    sectionComments: {
      basic: { type: String, default: '' },
      history: { type: String, default: '' },
      diagnosis: { type: String, default: '' },
      labs: { type: String, default: '' },
      medicines: { type: String, default: '' },
      followUp: { type: String, default: '' },
      interventions: { type: String, default: '' },
      counselling: { type: String, default: '' }
    },
    reviewHistory: [reviewRoundSchema]
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('StudentCaseRecord', studentCaseRecordSchema);
