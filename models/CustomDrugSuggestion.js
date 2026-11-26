const mongoose = require('mongoose');

const customDrugSuggestionSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: ['Single', 'Combination'], default: 'Single' },
    components: [String],
    category: { type: String, default: 'Other' },
    brandExamples: [String],
    commonStrengths: [String],
    routes: [String],
    suggestedByName: { type: String, default: 'Student' },
    suggestedById: { type: String, default: '' },
    collegeId: { type: String, default: '' },
    status: {
      type: String,
      enum: ['PENDING', 'APPROVED', 'REJECTED'],
      default: 'PENDING'
    },
    reviewedBy: { type: String, default: '' }
  },
  { timestamps: true }
);

module.exports = mongoose.model('CustomDrugSuggestion', customDrugSuggestionSchema);
