-- 12/24/26: Brock asked for a test post to check the wall end to end (“run a test post … and when we are done
-- lets get rid of the test post”). “Test Dog” (85mcxk86) went live at 10:03 a.m. from admin@brockalston.com
-- and was taken down at 10:05; its pictures are deleted. Flag it as a test so no count includes it
-- (Brock, 11/19: “flush any of those metrics … for ones that are just me”).
UPDATE entries SET is_test = 1 WHERE id = '85mcxk86' AND owner_email = 'admin@brockalston.com';
