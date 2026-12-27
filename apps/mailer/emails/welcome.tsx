import { Link, Text } from "react-email";
import { Layout, paragraph, textLink } from "./_components/Layout";

export default function WelcomeEmail() {
  return (
    <Layout preview="You're on the way to developing a lifelong habit.">
      <Text style={paragraph}>
        You're on the way to developing a lifelong habit that is{" "}
        <Link
          href="https://www.ncbi.nlm.nih.gov/pmc/articles/PMC6305886/"
          style={textLink}
        >
          scientifically proven
        </Link>{" "}
        to be good for you.
      </Text>
      <Text style={paragraph}>
        Take a few minutes each day to journal, and you'll start noticing the
        benefits as you look back on previous entries.
      </Text>
      <Text style={paragraph}>
        Starting today, you'll receive daily prompt emails to keep you
        journaling and working towards your goals.
      </Text>
      <Text style={paragraph}>
        If you ever want to stop receiving these emails, you can unsubscribe at
        any time.
      </Text>
      <Text style={paragraph}>
        Remember, everything you write in your journal is encrypted, so only{" "}
        <strong>you</strong> can read it.
      </Text>
      <Text style={paragraph}>
        Be sure to keep your journal password in a safe place, like a password
        manager, since your journal cannot be recovered without it.
      </Text>
      <Text style={paragraph}>
        Thanks for joining and good luck on your journaling journey!
      </Text>
    </Layout>
  );
}
