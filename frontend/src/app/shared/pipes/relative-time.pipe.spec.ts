import { RelativeTimePipe } from './relative-time.pipe';

describe('RelativeTimePipe', () => {
  let pipe: RelativeTimePipe;

  beforeEach(() => {
    pipe = new RelativeTimePipe();
  });

  it('should be created', () => {
    expect(pipe).toBeTruthy();
  });

  describe('edge cases', () => {
    it('should return empty string for null', () => {
      expect(pipe.transform(null)).toBe('');
    });

    it('should return empty string for undefined', () => {
      expect(pipe.transform(undefined)).toBe('');
    });

    it('should return empty string for empty string', () => {
      expect(pipe.transform('')).toBe('');
    });

    it('should return empty string for invalid date string', () => {
      expect(pipe.transform('not-a-date')).toBe('');
    });
  });

  describe('sub-second difference', () => {
    it('should return "0s ago" for timestamps less than 1 second ago', () => {
      const now = new Date().toISOString();
      expect(pipe.transform(now)).toBe('0s ago');
    });
  });

  describe('seconds', () => {
    it('should return seconds for difference < 60 seconds', () => {
      const thirtySecondsAgo = new Date(Date.now() - 30 * 1000).toISOString();
      expect(pipe.transform(thirtySecondsAgo)).toBe('30s ago');
    });

    it('should return "1s ago" for exactly 1 second ago', () => {
      const oneSecondAgo = new Date(Date.now() - 1000).toISOString();
      expect(pipe.transform(oneSecondAgo)).toBe('1s ago');
    });

    it('should return "59s ago" for 59 seconds ago', () => {
      const fiftyNineSecondsAgo = new Date(Date.now() - 59 * 1000).toISOString();
      expect(pipe.transform(fiftyNineSecondsAgo)).toBe('59s ago');
    });
  });

  describe('minutes', () => {
    it('should return "1m ago" for exactly 60 seconds ago', () => {
      const oneMinuteAgo = new Date(Date.now() - 60 * 1000).toISOString();
      expect(pipe.transform(oneMinuteAgo)).toBe('1m ago');
    });

    it('should return "45m ago" for 45 minutes ago', () => {
      const fortyFiveMinutesAgo = new Date(Date.now() - 45 * 60 * 1000).toISOString();
      expect(pipe.transform(fortyFiveMinutesAgo)).toBe('45m ago');
    });

    it('should return "59m ago" for 59 minutes ago', () => {
      const fiftyNineMinutesAgo = new Date(Date.now() - 59 * 60 * 1000).toISOString();
      expect(pipe.transform(fiftyNineMinutesAgo)).toBe('59m ago');
    });
  });

  describe('hours', () => {
    it('should return "1h ago" for exactly 60 minutes ago', () => {
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      expect(pipe.transform(oneHourAgo)).toBe('1h ago');
    });

    it('should return "3h ago" for 3 hours ago', () => {
      const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
      expect(pipe.transform(threeHoursAgo)).toBe('3h ago');
    });

    it('should return "23h ago" for 23 hours ago', () => {
      const twentyThreeHoursAgo = new Date(Date.now() - 23 * 60 * 60 * 1000).toISOString();
      expect(pipe.transform(twentyThreeHoursAgo)).toBe('23h ago');
    });
  });

  describe('days', () => {
    it('should return "1d ago" for exactly 24 hours ago', () => {
      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      expect(pipe.transform(oneDayAgo)).toBe('1d ago');
    });

    it('should return "15d ago" for 15 days ago', () => {
      const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
      expect(pipe.transform(fifteenDaysAgo)).toBe('15d ago');
    });

    it('should return "29d ago" for 29 days ago (just under a month threshold)', () => {
      const twentyNineDaysAgo = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString();
      expect(pipe.transform(twentyNineDaysAgo)).toBe('29d ago');
    });
  });

  describe('months', () => {
    it('should return "1mo ago" for exactly 30 days ago', () => {
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      expect(pipe.transform(thirtyDaysAgo)).toBe('1mo ago');
    });

    it('should return "6mo ago" for 180 days ago', () => {
      const sixMonthsAgo = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString();
      expect(pipe.transform(sixMonthsAgo)).toBe('6mo ago');
    });

    it('should return "12mo ago" for 364 days ago (just under a year threshold)', () => {
      const almostAYear = new Date(Date.now() - 364 * 24 * 60 * 60 * 1000).toISOString();
      expect(pipe.transform(almostAYear)).toBe('12mo ago');
    });
  });

  describe('years', () => {
    it('should return "1y ago" for exactly 365 days ago', () => {
      const oneYearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString();
      expect(pipe.transform(oneYearAgo)).toBe('1y ago');
    });

    it('should return "2y ago" for 730 days ago', () => {
      const twoYearsAgo = new Date(Date.now() - 730 * 24 * 60 * 60 * 1000).toISOString();
      expect(pipe.transform(twoYearsAgo)).toBe('2y ago');
    });

    it('should return "5y ago" for 5 years ago', () => {
      const fiveYearsAgo = new Date(Date.now() - 5 * 365 * 24 * 60 * 60 * 1000).toISOString();
      expect(pipe.transform(fiveYearsAgo)).toBe('5y ago');
    });
  });
});
